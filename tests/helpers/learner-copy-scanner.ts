import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import {
  getExamContract,
  hasExamContract,
  type RegisteredExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import {
  EXAM_WORD_PATTERNS,
  evaluateLessonExamWords,
  isExamWordRule,
  type ExamWordPatternSpec,
  type ExamWordTextSlice,
} from '@/lib/content/qa/exam-words';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { resolveSweepCourses, type CourseSweepEntry } from './course-registry';
import { TOKENS_AS_COST_RE } from './price-tokens';

/**
 * Shared AST + YAML scanner helper for Ticket #64 AC 1 & Glossary plain-words gates.
 *
 * Checks every learner-visible string in the app and authored content against:
 *   1. `$0`
 *   2. `deterministic` (case-insensitive)
 *   3. `probabilistic` (case-insensitive)
 *   4. `orthogonal` (case-insensitive)
 *   5. `brittle` (case-insensitive)
 *   6. `DAG`
 *   7. `TS 1.`–`TS 5.` (including dynamic `TS {id}` / ``TS ${id}`` prefixes)
 *   8. `Task Statement` / `Task Statements`
 *   9. `tokens` used as a cost / billing / metering metric
 *      (strict by default for app UI & learner-facing libs; API-economics rule in Lesson,
 *      widget-asset, and syllabus YAML — #202; no rule there for an exam that teaches API bills — #250)
 *  10. `archetype` (case-insensitive)
 *  11. `Ex N Lab` / `Ex N Concept Check` / `Concept Check`
 *  12. `A2UI` and internal widget class names (`ConfigInspector`, `ScenarioWalkthrough`)
 *  13. Widget version numbers (`v1.0.0` or dynamic `v{tableVersion}`)
 *  14. Title-cased `Topic Tests` / `Mock Exams` in learner-facing messages
 */

export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const LEARNER_FACING_LIB_FILES = [
  'src/lib/a2ui/simulations.ts',
  'src/lib/a2ui/config-inspector.ts',
  'src/lib/a2ui/finished-example.ts',
  'src/lib/a2ui/scenario-walkthrough.ts',
  'src/lib/a2ui/server-compiler.ts',
  'src/lib/a2ui/step-resilience.ts',
  'src/lib/assessments/grading.ts',
  'src/lib/assessments/offline-save.ts',
  'src/lib/assessments/types.ts',
  'src/lib/assessments/service.ts',
  'src/lib/auth/form-state.ts',
  'src/lib/auth/guest.ts',
  'src/lib/course/blueprint.ts',
  'src/lib/course/home-service.ts',
  'src/lib/course/learner-copy.ts',
  'src/lib/debrief/types.ts',
  'src/lib/debrief/mock-triage.ts',
  'src/lib/labs/shared/form.ts',
  'src/lib/lesson/quiz.ts',
  'src/lib/lesson/step-openers.ts',
  'src/lib/lesson/step-widgets.ts',
  'src/lib/limits/degradation.ts',
  'src/lib/limits/quotas.ts',
  'src/lib/limits/spend.ts',
  'src/lib/mastery/types.ts',
  'src/lib/mocks/format-remaining.ts',
  'src/lib/mocks/service.ts',
  'src/lib/tutor/message-limits.ts',
  'src/app/(auth)/actions.ts',
];

const IGNORED_JSX_ATTRS = new Set([
  'className',
  'class',
  'id',
  'htmlFor',
  'name',
  'href',
  'src',
  'type',
  'role',
  'target',
  'rel',
  'value',
  'defaultValue',
  'key',
  'stroke',
  'strokeWidth',
  'strokeLinecap',
  'strokeLinejoin',
  'fill',
  'viewBox',
  'd',
  'xmlns',
  'popover',
  'popoverTarget',
  'popoverTargetAction',
  'inputMode',
  'autoComplete',
  'autoCapitalize',
  'autoCorrect',
  'spellCheck',
  'method',
  'encType',
  'action',
  'formMethod',
  'accept',
  'aria-controls',
  'aria-labelledby',
  'aria-describedby',
  'aria-live',
]);

const LEARNER_VISIBLE_LIB_PROPERTY_NAMES = new Set([
  'verdict',
  'summary',
  'detail',
  'label',
  'description',
  'defaultSummary',
  'defaultTitle',
  'message',
  'msg',
  'suggestion',
  'guidance',
  'error',
  'deterministicCostLabel',
  'unassistedPolicySummary',
  'policyVerdict',
  'reason',
  'title',
  'subtitle',
  'heading',
  'details',
  'coversStepTitle',
]);

const LEARNER_VISIBLE_LIB_CONST_PREFIXES = [
  'AUTH_MESSAGES',
  'CPN_AND_PEARSON_VUE_LOGISTICS',
  'DEBRIEF_',
  'FINISHED_EXAMPLE_',
  'LAB_',
  'MOCK_DEBRIEF_',
  'LESSON_SCENARIO_',
  'MASTERY_BAND_LABELS',
  'STEP_WIDGET_LOAD_ERROR_MESSAGE',
];

export interface ExtractedString {
  file: string;
  line: number;
  text: string;
  followedByInterpolation: boolean;
  interpolationHint?: string;
}

export interface BannedViolation {
  file: string;
  line: number;
  rule: string;
  text: string;
}

export type TokenCopyPolicy = 'strict' | 'api-economics' | 'api-billing';

export interface CheckLearnerStringOptions {
  /**
   * Defaults to `'strict'` (app UI, learner-facing UI libraries, and Tutor chrome).
   * Pass `'api-economics'` only for Lesson, widget-asset, and syllabus YAML (#202).
   * `'api-billing'` is the same surface of an exam whose contract sets `teachesApiBilling` (#250):
   * it allows bill and price wording, and decimal prices such as `$0.80`, but never a bare `$0`.
   */
  tokenPolicy?: TokenCopyPolicy;
}

const ZERO_DOLLARS_RE = /(?<!\w)\$0(?![\d,])/;
/** A complete zero amount: `$0`, `$0.` or `$0.00`, but not `$0.80` or `$0.05`. */
const COMPLETE_ZERO_DOLLARS_RE = /(?<!\w)\$0(?!,?\d|\.\d*[1-9])/;

export function checkLearnerStringForBannedTerms(
  entry: Pick<ExtractedString, 'text' | 'followedByInterpolation' | 'interpolationHint'>,
  options?: CheckLearnerStringOptions
): string[] {
  const { text, followedByInterpolation, interpolationHint } = entry;
  const tokenPolicy = options?.tokenPolicy ?? 'strict';
  const rules: string[] = [];

  const zeroDollars = tokenPolicy === 'api-billing' ? COMPLETE_ZERO_DOLLARS_RE : ZERO_DOLLARS_RE;
  if (zeroDollars.test(text)) {
    rules.push('$0');
  }

  if (/deterministic/i.test(text)) {
    rules.push('deterministic');
  }

  if (/probabilistic/i.test(text)) {
    rules.push('probabilistic');
  }

  if (/\borthogonal\b/i.test(text)) {
    rules.push('orthogonal');
  }

  if (/\bbrittle\b/i.test(text)) {
    rules.push('brittle');
  }

  if (/\bDAG\b/.test(text)) {
    rules.push('DAG');
  }

  if (/\bTS\s+[1-5]\./.test(text) || (followedByInterpolation && /\bTS\s*$/.test(text))) {
    rules.push('TS 1.');
  }

  if (/\bTask Statements?\b/i.test(text)) {
    rules.push('Task Statement');
  }

  if (/\bEx\s+\d+\s+(?:Lab|Concept Check|A2UI)\b/i.test(text)) {
    rules.push('Ex N Lab');
  }

  if (/\bConcept Check\b/i.test(text)) {
    rules.push('Concept Check');
  }

  if (/\bA2UI\b/.test(text)) {
    rules.push('A2UI');
  }

  if (
    /\b(?:ConfigInspector|ScenarioWalkthrough|RequestLab|WhatIfLab)\b/.test(text) ||
    /\b(?:Request\s+Lab|What-?if\s+Lab)\b/i.test(text)
  ) {
    rules.push('internal-widget-class');
  }

  if (/\b(?:Topic Tests|Mock Exams)\b/.test(text)) {
    rules.push('title-cased-assessment-plural');
  }

  if (tokenPolicy === 'api-economics') {
    if (TOKENS_AS_COST_RE.test(text)) {
      rules.push('tokens-as-cost');
    }
  } else if (
    tokenPolicy === 'strict' &&
    (TOKENS_AS_COST_RE.test(text) ||
      /\btokens?\s+(?:cost|used|per\s+turn|budget)\b/i.test(text) ||
      /\b(?:cost|budget|completion)\s+tokens?\b/i.test(text) ||
      /\btoken\s+(?:cost|budget|limit|usage)\b/i.test(text) ||
      /\([+-]?\d[\d,]*\s+tokens?\)/i.test(text))
  ) {
    rules.push('tokens-as-cost');
  }

  if (/\barchetype\b/i.test(text)) {
    rules.push('archetype');
  }

  if (
    /\bv\d+\.\d+\.\d+\b/i.test(text) ||
    (followedByInterpolation &&
      /(?:^|[\s·(])v$/i.test(text) &&
      Boolean(
        interpolationHint &&
          /version/i.test(interpolationHint) &&
          !/examGuideVersion|corpusVersion|docVersion/i.test(interpolationHint)
      ))
  ) {
    rules.push('widget-version');
  }

  return rules;
}

function getLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function isInsideIgnoredUiContext(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node.parent;
  let child: ts.Node = node;

  while (curr) {
    if (
      ts.isImportDeclaration(curr) ||
      ts.isExportDeclaration(curr) ||
      ts.isImportTypeNode(curr) ||
      ts.isTypeNode(curr) ||
      ts.isTypeAliasDeclaration(curr) ||
      ts.isInterfaceDeclaration(curr) ||
      ts.isTypeParameterDeclaration(curr) ||
      ts.isThrowStatement(curr)
    ) {
      return true;
    }

    // Only skip the `case '...'` expression itself, NEVER the statements inside the case block
    if (ts.isCaseClause(curr) && curr.expression === child) {
      return true;
    }

    if (ts.isPropertyAssignment(curr) && curr.name === child) {
      return true;
    }

    if (
      ts.isBinaryExpression(curr) &&
      (curr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
    ) {
      return true;
    }

    if (ts.isJsxAttribute(curr)) {
      const attrName = curr.name.getText();
      if (attrName.startsWith('data-') || IGNORED_JSX_ATTRS.has(attrName)) {
        return true;
      }
      return false;
    }

    if (ts.isCallExpression(curr) && curr.expression !== child) {
      const callee = curr.expression.getText();
      if (
        callee.startsWith('console.') ||
        callee === 'fetch' ||
        callee === 'RegExp' ||
        callee === 'encodeURIComponent' ||
        callee === 'decodeURIComponent' ||
        callee === 'makeSubmissionId' ||
        callee.includes('localStorage.') ||
        callee.includes('sessionStorage.') ||
        callee.includes('dataModel.') ||
        callee.includes('searchParams.') ||
        callee.includes('headers.') ||
        callee.includes('resolveStatePath') ||
        callee.includes('querySelector') ||
        callee.includes('closest')
      ) {
        return true;
      }
    }

    if (ts.isNewExpression(curr)) {
      const callee = curr.expression.getText();
      if (callee === 'Error' || callee === 'RegExp' || callee === 'URL' || callee === 'URLSearchParams') {
        return true;
      }
    }

    if (ts.isPropertyAssignment(curr) && curr.initializer === child) {
      const keyName = ts.isIdentifier(curr.name)
        ? curr.name.text
        : ts.isStringLiteral(curr.name)
          ? curr.name.text
          : '';
      if (
        keyName === 'fn' ||
        keyName === 'surfaceId' ||
        keyName === 'statePath' ||
        keyName === 'code' ||
        keyName === 'event' ||
        keyName === 'name' ||
        keyName === 'action' ||
        keyName === 'href' ||
        keyName === 'className' ||
        keyName === 'badgeClass' ||
        keyName === 'borderClass' ||
        keyName === 'version' ||
        keyName === 'tableVersion' ||
        keyName === 'layout' ||
        keyName === 'archetype'
      ) {
        return true;
      }
    }

    child = curr;
    curr = curr.parent;
  }

  return false;
}

export function extractUiStringsFromSource(file: string, sourceText: string): ExtractedString[] {
  const sf = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const out: ExtractedString[] = [];

  function visit(node: ts.Node): void {
    if (ts.isJsxText(node)) {
      const raw = node.getText(sf);
      const trimmed = raw.replace(/\s+/g, ' ').trim();
      if (trimmed) {
        let followedByInterpolation = false;
        let interpolationHint: string | undefined;
        if (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) {
          const children = node.parent.children;
          const idx = children.indexOf(node);
          const next = idx >= 0 ? children[idx + 1] : undefined;
          if (next && ts.isJsxExpression(next) && next.expression) {
            followedByInterpolation = true;
            interpolationHint = next.expression.getText(sf);
          }
        }
        out.push({
          file,
          line: getLine(sf, node.getStart(sf)),
          text: trimmed,
          followedByInterpolation,
          interpolationHint,
        });
      }
      return;
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isInsideIgnoredUiContext(node)) {
        const text = node.text.trim();
        if (text) {
          out.push({
            file,
            line: getLine(sf, node.getStart(sf)),
            text,
            followedByInterpolation: false,
          });
        }
      }
      return;
    }

    if (ts.isTemplateExpression(node)) {
      if (!isInsideIgnoredUiContext(node)) {
        const headText = node.head.text;
        const firstExprHint = node.templateSpans[0]?.expression.getText(sf);
        if (headText.trim()) {
          out.push({
            file,
            line: getLine(sf, node.head.getStart(sf)),
            text: headText,
            followedByInterpolation: node.templateSpans.length > 0,
            interpolationHint: firstExprHint,
          });
        }
        for (let i = 0; i < node.templateSpans.length; i++) {
          const span = node.templateSpans[i];
          visit(span.expression);
          const litText = span.literal.text;
          const nextSpan = node.templateSpans[i + 1];
          if (litText.trim()) {
            out.push({
              file,
              line: getLine(sf, span.literal.getStart(sf)),
              text: litText,
              followedByInterpolation: Boolean(nextSpan),
              interpolationHint: nextSpan?.expression.getText(sf),
            });
          }
        }
      }
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return out;
}

function isInsideLearnerLibValue(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node.parent;
  let child: ts.Node = node;
  let insideReturnStatement = false;
  let crossedInnerFunction = false;

  while (curr) {
    if (
      ts.isImportDeclaration(curr) ||
      ts.isThrowStatement(curr) ||
      ts.isTypeNode(curr) ||
      ts.isInterfaceDeclaration(curr) ||
      ts.isTypeAliasDeclaration(curr)
    ) {
      return false;
    }

    if (
      ts.isBinaryExpression(curr) &&
      (curr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
        curr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
    ) {
      return false;
    }

    if (ts.isReturnStatement(curr) && !crossedInnerFunction) {
      insideReturnStatement = true;
    }

    if (
      ts.isFunctionDeclaration(curr) ||
      ts.isFunctionExpression(curr) ||
      ts.isArrowFunction(curr) ||
      ts.isMethodDeclaration(curr)
    ) {
      if (!crossedInnerFunction) {
        const fnName =
          (ts.isFunctionDeclaration(curr) ||
            ts.isFunctionExpression(curr) ||
            ts.isMethodDeclaration(curr)) &&
          curr.name &&
          ts.isIdentifier(curr.name)
            ? curr.name.text
            : ts.isVariableDeclaration(curr.parent) && ts.isIdentifier(curr.parent.name)
              ? curr.parent.name.text
              : '';
        const isDirectArrowReturn = ts.isArrowFunction(curr) && !ts.isBlock(curr.body);
        if ((insideReturnStatement || isDirectArrowReturn) && fnName.startsWith('format')) {
          return true;
        }
      }
      crossedInnerFunction = true;
      insideReturnStatement = false;
    }

    if (ts.isPropertyAssignment(curr) && curr.initializer === child) {
      const propName = ts.isIdentifier(curr.name)
        ? curr.name.text
        : ts.isStringLiteral(curr.name)
          ? curr.name.text
          : '';
      if (LEARNER_VISIBLE_LIB_PROPERTY_NAMES.has(propName)) {
        return true;
      }
      if (
        propName === 'code' ||
        propName === 'event' ||
        propName === 'archetype' ||
        propName === 'component' ||
        propName === 'stateKey'
      ) {
        return false;
      }
    }

    if (ts.isBinaryExpression(curr) && curr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const lhs = curr.left.getText();
      if (lhs.endsWith('.verdict') || lhs.endsWith('.summary') || lhs.endsWith('.label')) {
        return true;
      }
    }

    if (ts.isVariableDeclaration(curr) && ts.isIdentifier(curr.name)) {
      const varName = curr.name.text;
      if (
        LEARNER_VISIBLE_LIB_CONST_PREFIXES.some((prefix) => varName.startsWith(prefix)) ||
        varName === 'verdict' ||
        varName === 'policyVerdict' ||
        varName === 'summary' ||
        varName === 'label' ||
        varName === 'tsLabels' ||
        varName === 'detailParts' ||
        varName === 'failedChecks' ||
        varName === 'coversStepTitle'
      ) {
        return true;
      }
    }

    if (ts.isCallExpression(curr) && curr.expression !== child) {
      const callee = curr.expression.getText();
      if (callee === 'reject' || callee === 'failedChecks.push') {
        return true;
      }
    }

    child = curr;
    curr = curr.parent;
  }

  return false;
}

export function extractLearnerLibStringsFromSource(
  file: string,
  sourceText: string
): ExtractedString[] {
  const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: ExtractedString[] = [];

  function visit(node: ts.Node): void {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (isInsideLearnerLibValue(node)) {
        const text = node.text.trim();
        if (text) {
          out.push({
            file,
            line: getLine(sf, node.getStart(sf)),
            text,
            followedByInterpolation: false,
          });
        }
      }
      return;
    }

    if (ts.isTemplateExpression(node)) {
      if (isInsideLearnerLibValue(node)) {
        const headText = node.head.text;
        const firstExprHint = node.templateSpans[0]?.expression.getText(sf);
        if (headText.trim()) {
          out.push({
            file,
            line: getLine(sf, node.head.getStart(sf)),
            text: headText,
            followedByInterpolation: node.templateSpans.length > 0,
            interpolationHint: firstExprHint,
          });
        }
        for (let i = 0; i < node.templateSpans.length; i++) {
          const span = node.templateSpans[i];
          visit(span.expression);
          const litText = span.literal.text;
          const nextSpan = node.templateSpans[i + 1];
          if (litText.trim()) {
            out.push({
              file,
              line: getLine(sf, span.literal.getStart(sf)),
              text: litText,
              followedByInterpolation: Boolean(nextSpan),
              interpolationHint: nextSpan?.expression.getText(sf),
            });
          }
        }
      }
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return out;
}

function collectUiFiles(dirRel: string, repoRoot: string = REPO_ROOT): string[] {
  const absDir = path.join(repoRoot, dirRel);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (
          rel === 'src/app/api' ||
          rel === 'src/app/auth' ||
          rel === 'src/app/callback' ||
          rel === 'src/app/sign-out'
        ) {
          continue;
        }
        walk(full);
      } else if (entry.isFile() && (rel.endsWith('.tsx') || rel.endsWith('.ts'))) {
        if (rel === 'src/app/(auth)/actions.ts') continue;
        if (rel.endsWith('/route.ts')) continue;
        results.push(rel);
      }
    }
  }

  walk(absDir);
  return results.sort();
}

function collectYamlFiles(dirRel: string, repoRoot: string = REPO_ROOT): string[] {
  const absDir = path.join(repoRoot, dirRel);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && rel.endsWith('.yaml')) {
        results.push(rel);
      }
    }
  }

  walk(absDir);
  return results.sort();
}

const ASSET_NON_LEARNER_KEYS = new Set([
  'asset_id',
  'widget_kind',
  'covers_beat_id',
  'task_statement_ids',
  'citation_refs',
  'description',
  'tutor_notes',
  'archetype',
  'layout',
  'surface_id',
  'id',
  'from',
  'to',
  'role',
  'kind',
  'next_stage_id',
  'correct_option_ids',
  'answer_key',
  'format',
  'file_path',
  'stage_id',
  'choice_id',
  'check_kind',
  'format_checks',
]);

export function extractLearnerStringsFromAssetYaml(file: string, rawYaml: string): ExtractedString[] {
  const parsed = parseYaml(rawYaml) as unknown;
  const out: ExtractedString[] = [];

  function walk(value: unknown): void {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) {
        out.push({ file, line: 1, text: trimmed, followedByInterpolation: false });
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (ASSET_NON_LEARNER_KEYS.has(k) || k === 'lab') continue;
        if (k === 'finished_example' && v && typeof v === 'object' && !Array.isArray(v)) {
          const fe = v as Record<string, unknown>;
          for (const field of [fe.company_line, fe.path, fe.content]) {
            walk(field);
          }
          if (Array.isArray(fe.annotations)) {
            for (const ann of fe.annotations) {
              if (ann && typeof ann === 'object' && !Array.isArray(ann)) {
                walk((ann as Record<string, unknown>).note);
              }
            }
          }
          continue;
        }
        walk(v);
      }
    }
  }

  walk(parsed);
  // A lab knows its own ids, so its texts come from the same list as the Section 17 scan.
  const lab = (parsed as { lab?: unknown } | null)?.lab;
  for (const { text } of collectLabTexts(lab)) walk(text);
  return out;
}

function extractLearnerStringsFromLessonYaml(file: string, rawYaml: string): ExtractedString[] {
  const parsed = parseYaml(rawYaml) as
    | {
        learner_title?: unknown;
        teaching_beats?: Array<{
          beat_id?: unknown;
          learner?: {
            title?: unknown;
            explain?: unknown;
            try_it?: unknown;
            opener?: unknown;
            starters?: unknown[];
          };
        }>;
      }
    | null;
  if (!parsed || typeof parsed !== 'object') return [];
  const out: ExtractedString[] = [];
  const pushStr = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      out.push({ file, line: 1, text: val.trim(), followedByInterpolation: false });
    }
  };
  pushStr(parsed.learner_title);
  for (const beat of parsed.teaching_beats ?? []) {
    if (!beat?.learner) continue;
    pushStr(beat.learner.title);
    pushStr(beat.learner.explain);
    pushStr(beat.learner.try_it);
    pushStr(beat.learner.opener);
    for (const s of beat.learner.starters ?? []) pushStr(s);
  }
  return out;
}

/**
 * Scans a single Lesson YAML file's learner-facing strings, applying:
 *   - #104's exam-word rule: each exam word (`deterministic`, `probabilistic`, `orthogonal`,
 *     `brittle`, `DAG`) is allowed at most once per Lesson when paired with a plain-English
 *     explanation; used alone or twice+ in the same Lesson, it produces a violation.
 *   - #202's API-economics token rule: Claude API token-economics terms are allowed while
 *     app running-cost/billing/quota phrasing (`$0`, `$0 tokens`, `0 tokens`, `tokens billed`,
 *     `tokens spent`, `token burn`, `token quota`) and all internal jargon remain strictly banned.
 *     Pass the course's `tokenPolicy` from `resolveCourseCopyRules` to apply its contract (#250).
 */
export function scanLessonYamlForBannedTerms(
  file: string,
  rawYaml: string,
  options?: {
    examWordPatterns?: readonly ExamWordPatternSpec[];
    tokenPolicy?: TokenCopyPolicy;
  }
): { stringsScanned: number; violations: BannedViolation[] } {
  const parsed = parseYaml(rawYaml) as
    | {
        learner_title?: unknown;
        teaching_beats?: Array<{
          beat_id?: unknown;
          learner?: {
            title?: unknown;
            explain?: unknown;
            try_it?: unknown;
            opener?: unknown;
            starters?: unknown[];
          };
        }>;
      }
    | null;
  if (!parsed || typeof parsed !== 'object') {
    return { stringsScanned: 0, violations: [] };
  }

  const slices: Array<ExamWordTextSlice & { entry: ExtractedString }> = [];
  const pushSlice = (field: string, val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      const text = val.trim();
      slices.push({
        field,
        text,
        entry: { file, line: 1, text, followedByInterpolation: false },
      });
    }
  };

  pushSlice('learner_title', parsed.learner_title);
  const beats = parsed.teaching_beats ?? [];
  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    if (!beat?.learner) continue;
    const prefix =
      typeof beat.beat_id === 'string' && beat.beat_id.trim()
        ? `teaching_beats[${beat.beat_id.trim()}].learner`
        : `teaching_beats[${i}].learner`;
    pushSlice(`${prefix}.title`, beat.learner.title);
    pushSlice(`${prefix}.explain`, beat.learner.explain);
    pushSlice(`${prefix}.try_it`, beat.learner.try_it);
    pushSlice(`${prefix}.opener`, beat.learner.opener);
    const starters = beat.learner.starters ?? [];
    for (let s = 0; s < starters.length; s++) {
      pushSlice(`${prefix}.starters[${s}]`, starters[s]);
    }
  }

  const violations: BannedViolation[] = [];

  // 1. Enforce all non-exam-word banned patterns on every Lesson field, applying #202's
  //    API-economics token rule so Lessons can teach Claude API token sizing and cost.
  for (const slice of slices) {
    for (const rule of checkLearnerStringForBannedTerms(slice.entry, {
      tokenPolicy: options?.tokenPolicy ?? 'api-economics',
    })) {
      if (isExamWordRule(rule)) continue;
      violations.push({ file, line: 1, rule, text: slice.text });
    }
  }

  // 2. Enforce contract exam-word rule across the whole Lesson (once per Lesson, next to plain explanation)
  const examWordResult = evaluateLessonExamWords(
    slices.map((s) => ({ field: s.field, text: s.text })),
    { patterns: options?.examWordPatterns ?? EXAM_WORD_PATTERNS }
  );
  for (const v of examWordResult.violations) {
    violations.push({
      file,
      line: 1,
      rule: v.word,
      text: `${v.field}: ${v.message}`,
    });
  }

  return { stringsScanned: slices.length, violations };
}

export function extractLearnerStringsFromSyllabusYaml(
  file: string,
  rawYaml: string
): ExtractedString[] {
  const parsed = parseYaml(rawYaml) as
    | {
        exam_domains?: Array<{ title?: unknown }>;
        topics?: Array<{ learner_title?: unknown }>;
      }
    | null;
  if (!parsed || typeof parsed !== 'object') return [];
  const out: ExtractedString[] = [];
  const pushStr = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      out.push({ file, line: 1, text: val.trim(), followedByInterpolation: false });
    }
  };
  for (const domain of parsed.exam_domains ?? []) {
    pushStr(domain?.title);
  }
  for (const topic of parsed.topics ?? []) {
    pushStr(topic?.learner_title);
  }
  return out;
}

/** The copy rules that a course's exam contract sets for its Lessons, widgets and syllabus. */
export interface CourseCopyRules {
  examWordPatterns: readonly ExamWordPatternSpec[];
  tokenPolicy: TokenCopyPolicy;
}

function copyRulesOf(contract: RegisteredExamContract): CourseCopyRules {
  return {
    examWordPatterns: contract.examWordPatterns,
    tokenPolicy: contract.teachesApiBilling ? 'api-billing' : 'api-economics',
  };
}

export function resolveCourseCopyRules(
  course: CourseSweepEntry,
  repoRoot: string = REPO_ROOT
): CourseCopyRules {
  const syllabusAbs = path.join(repoRoot, course.syllabusRelPath);
  let examCode = course.examCode;
  let guideVersion = '';
  if (fs.existsSync(syllabusAbs)) {
    try {
      const parsed = parseYaml(fs.readFileSync(syllabusAbs, 'utf8')) as
        | { exam_code?: unknown; exam_guide_version?: unknown }
        | null;
      if (typeof parsed?.exam_code === 'string' && parsed.exam_code.trim()) {
        examCode = normalizeExamCode(parsed.exam_code);
      }
      if (typeof parsed?.exam_guide_version === 'string' && parsed.exam_guide_version.trim()) {
        guideVersion = parsed.exam_guide_version.trim();
      }
    } catch {
      // Fall back to course registry examCode below
    }
  }
  if (guideVersion && hasExamContract(examCode, guideVersion)) {
    return copyRulesOf(getExamContract(examCode, guideVersion));
  }
  const fallbackVersion =
    examCode === 'ccar-f' ? '1.2' : examCode === 'ccdv-f' ? '1.1' : examCode === 'demo-f' ? '1.0' : '';
  if (fallbackVersion && hasExamContract(examCode, fallbackVersion)) {
    return copyRulesOf(getExamContract(examCode, fallbackVersion));
  }
  return {
    examWordPatterns: examCode === 'ccar-f' ? EXAM_WORD_PATTERNS : [],
    tokenPolicy: 'api-economics',
  };
}

export function scanAllLearnerVisibleStrings(options?: {
  repoRoot?: string;
  examCode?: string | null;
}): {
  filesScanned: number;
  stringsScanned: number;
  syllabiScanned: string[];
  violations: BannedViolation[];
} {
  const repoRoot = options?.repoRoot ?? REPO_ROOT;
  const courses = resolveSweepCourses({ examCode: options?.examCode });
  const uiFiles = [
    ...collectUiFiles('src/components', repoRoot),
    ...collectUiFiles('src/app', repoRoot),
  ];

  const assetFileSet = new Set<string>();
  const lessonFileSet = new Set<string>();
  const copyRulesByFile = new Map<string, CourseCopyRules>();
  const syllabusRelSet = new Set<string>();
  for (const course of courses) {
    const copyRules = resolveCourseCopyRules(course, repoRoot);
    for (const rel of collectYamlFiles(course.assetsDirRel, repoRoot)) {
      assetFileSet.add(rel);
      copyRulesByFile.set(rel, copyRules);
    }
    for (const rel of collectYamlFiles(course.lessonsDirRel, repoRoot)) {
      lessonFileSet.add(rel);
      copyRulesByFile.set(rel, copyRules);
    }
    const syllabusAbs = path.join(repoRoot, course.syllabusRelPath);
    if (fs.existsSync(syllabusAbs)) {
      syllabusRelSet.add(course.syllabusRelPath);
      copyRulesByFile.set(course.syllabusRelPath, copyRules);
    }
  }
  const assetFiles = Array.from(assetFileSet).sort();
  const lessonFiles = Array.from(lessonFileSet).sort();
  const syllabiScanned = Array.from(syllabusRelSet).sort();

  const violations: BannedViolation[] = [];
  let stringsScanned = 0;
  let libFilesScanned = 0;

  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const extracted = extractUiStringsFromSource(rel, src);
    stringsScanned += extracted.length;
    for (const item of extracted) {
      for (const rule of checkLearnerStringForBannedTerms(item)) {
        violations.push({ file: item.file, line: item.line, rule, text: item.text });
      }
    }
  }

  for (const rel of LEARNER_FACING_LIB_FILES) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    libFilesScanned += 1;
    const src = fs.readFileSync(abs, 'utf8');
    const extracted = extractLearnerLibStringsFromSource(rel, src);
    stringsScanned += extracted.length;
    for (const item of extracted) {
      for (const rule of checkLearnerStringForBannedTerms(item)) {
        violations.push({ file: item.file, line: item.line, rule, text: item.text });
      }
    }
  }

  for (const rel of assetFiles) {
    const raw = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const extracted = extractLearnerStringsFromAssetYaml(rel, raw);
    stringsScanned += extracted.length;
    for (const item of extracted) {
      for (const rule of checkLearnerStringForBannedTerms(item, {
        tokenPolicy: copyRulesByFile.get(rel)?.tokenPolicy ?? 'api-economics',
      })) {
        violations.push({ file: item.file, line: item.line, rule, text: item.text });
      }
    }
  }

  for (const rel of lessonFiles) {
    const raw = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const lessonScan = scanLessonYamlForBannedTerms(rel, raw, copyRulesByFile.get(rel));
    stringsScanned += lessonScan.stringsScanned;
    violations.push(...lessonScan.violations);
  }

  for (const syllabusRel of syllabiScanned) {
    const syllabusAbs = path.join(repoRoot, syllabusRel);
    const raw = fs.readFileSync(syllabusAbs, 'utf8');
    const extracted = extractLearnerStringsFromSyllabusYaml(syllabusRel, raw);
    stringsScanned += extracted.length;
    for (const item of extracted) {
      for (const rule of checkLearnerStringForBannedTerms(item, {
        tokenPolicy: copyRulesByFile.get(syllabusRel)?.tokenPolicy ?? 'api-economics',
      })) {
        violations.push({ file: item.file, line: item.line, rule, text: item.text });
      }
    }
  }

  return {
    filesScanned:
      uiFiles.length +
      libFilesScanned +
      assetFiles.length +
      lessonFiles.length +
      syllabiScanned.length,
    stringsScanned,
    syllabiScanned,
    violations,
  };
}
