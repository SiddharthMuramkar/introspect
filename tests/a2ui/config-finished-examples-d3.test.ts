import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { countFinishedExampleWords, splitFinishedExampleLines } from '@/lib/a2ui/finished-example';
import type { z } from 'zod';
import {
  ConfigInspectorAssetSchema,
  LessonSchema,
  WidgetAssetSchema,
} from '@/lib/content/schemas';
import {
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromAssetYaml,
} from '../helpers/learner-copy-scanner';

type ConfigInspectorAsset = z.infer<typeof ConfigInspectorAssetSchema>;

interface Domain3ExampleSpec {
  readonly lessonCode: string;
  readonly assetRelPath: string;
  readonly expectedFileKind: 'claude_md' | 'rules_md' | 'settings_json' | 'review_md';
  readonly expectedPath: string;
  readonly stepsThatMustFailOnPaste: readonly {
    readonly beatId: string;
    readonly stepNumber: number;
    readonly targetTabIds: readonly string[];
  }[];
  readonly forbiddenLeaks: readonly string[];
}

const DOMAIN_3_EXAMPLES: readonly Domain3ExampleSpec[] = [
  {
    lessonCode: '3.1.1',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    expectedFileKind: 'claude_md',
    expectedPath: 'CLAUDE.md',
    stepsThatMustFailOnPaste: [
      { beatId: 'beat_3_at_import_modularity', stepNumber: 3, targetTabIds: ['root_claude_md'] },
      { beatId: 'beat_4_actionable_vs_advisory', stepNumber: 4, targetTabIds: ['root_claude_md'] },
    ],
    forbiddenLeaks: ['CedarGrid', 'architecture-overview', '../docs/', 'pnpm', 'packages/metrics'],
  },
  {
    lessonCode: '3.1.2',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    expectedFileKind: 'rules_md',
    expectedPath: '.claude/rules/menu-pages.md',
    stepsThatMustFailOnPaste: [
      { beatId: 'beat_3_glob_precision', stepNumber: 3, targetTabIds: ['api_handlers_rule'] },
      { beatId: 'beat_3_glob_precision', stepNumber: 3, targetTabIds: ['sql_migrations_rule'] },
      {
        beatId: 'beat_3_glob_precision',
        stepNumber: 3,
        targetTabIds: ['api_handlers_rule', 'sql_migrations_rule'],
      },
    ],
    forbiddenLeaks: ['services/api/src/routes', 'db/migrations', 'api-handlers', 'sql-migrations'],
  },
  {
    lessonCode: '3.1.3',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    expectedFileKind: 'settings_json',
    expectedPath: '.claude/settings.json',
    stepsThatMustFailOnPaste: [
      {
        beatId: 'beat_3_deny_ask_allow_precedence',
        stepNumber: 3,
        targetTabIds: ['project_settings'],
      },
    ],
    forbiddenLeaks: ['QuarryDB', 'QUARRY_', 'pnpm', 'git push --force', 'git commit', '.env', 'rm -rf'],
  },
  {
    lessonCode: '3.4.2',
    assetRelPath: 'content/assets/domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    expectedFileKind: 'review_md',
    expectedPath: 'REVIEW.md',
    stepsThatMustFailOnPaste: [
      {
        beatId: 'beat_2_severity_and_scope_boundaries',
        stepNumber: 2,
        targetTabIds: ['repo_review_md'],
      },
      {
        beatId: 'beat_3_false_positive_guardrails',
        stepNumber: 3,
        targetTabIds: ['repo_review_md'],
      },
    ],
    forbiddenLeaks: [
      'Solstice',
      'services/billing',
      'services/query-engine',
      'packages/generated',
      'pnpm-lock.yaml',
      'Prettier',
      'ESLint',
      'file:line',
    ],
  },
];

function loadConfigAsset(relPath: string): { rawYaml: string; asset: ConfigInspectorAsset } {
  const absPath = path.resolve(process.cwd(), relPath);
  const rawYaml = fs.readFileSync(absPath, 'utf8');
  const parsed = WidgetAssetSchema.parse(parseYaml(rawYaml));
  expect(parsed.widget_kind).toBe('config_inspector');
  return { rawYaml, asset: ConfigInspectorAssetSchema.parse(parsed) };
}

describe('Ticket #172 — Domain 3 finished examples', () => {
  for (const spec of DOMAIN_3_EXAMPLES) {
    describe(`${spec.lessonCode} (${path.basename(spec.assetRelPath)})`, () => {
      it('parses with WidgetAssetSchema and satisfies line, annotation, word-count, and learner-copy rules', () => {
        const { rawYaml, asset } = loadConfigAsset(spec.assetRelPath);
        const example = asset.finished_example;
        expect(example).toBeDefined();
        if (!example) return;

        expect(example.file_kind).toBe(spec.expectedFileKind);
        expect(example.path).toBe(spec.expectedPath);
        expect(example.company_line.length).toBeGreaterThan(0);
        expect(example.company_line.length).toBeLessThanOrEqual(160);
        expect(example.company_line).not.toMatch(/[\r\n]/);

        const lines = splitFinishedExampleLines(example.content);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        expect(lines.length).toBeLessThanOrEqual(20);
        for (const [idx, line] of lines.entries()) {
          expect(line.length, `Line ${idx + 1} exceeds 80 chars: ${line}`).toBeLessThanOrEqual(80);
        }

        expect(example.annotations.length).toBeGreaterThanOrEqual(4);
        expect(example.annotations.length).toBeLessThanOrEqual(8);

        const seenLines = new Set<number>();
        for (const annotation of example.annotations) {
          expect(Number.isInteger(annotation.line)).toBe(true);
          expect(annotation.line).toBeGreaterThanOrEqual(1);
          expect(annotation.line).toBeLessThanOrEqual(lines.length);
          expect(seenLines.has(annotation.line)).toBe(false);
          seenLines.add(annotation.line);

          const words = countFinishedExampleWords(annotation.note);
          expect(words, `Line ${annotation.line} note has ${words} words`).toBeGreaterThan(0);
          expect(words, `Line ${annotation.line} note has ${words} words`).toBeLessThanOrEqual(25);
        }

        const learnerStrings = extractLearnerStringsFromAssetYaml(spec.assetRelPath, rawYaml);
        const violations = learnerStrings.flatMap((entry) =>
          checkLearnerStringForBannedTerms(entry).map((rule) => `${entry.file}:${entry.line}: ${rule}`)
        );
        expect(violations).toEqual([]);

        const combined = [
          example.company_line,
          example.path,
          example.content,
          ...example.annotations.map((a) => a.note),
        ].join('\n');
        for (const leak of spec.forbiddenLeaks) {
          expect(combined.toLowerCase()).not.toContain(leak.toLowerCase());
        }
      });

      it('passes validateConfigFiles standalone for its file_kind with zero errors and zero warnings', () => {
        const { asset } = loadConfigAsset(spec.assetRelPath);
        const example = asset.finished_example!;

        const result = validateConfigFiles({
          files: [
            {
              fileId: 'finished_example',
              path: example.path,
              format: example.file_kind,
              content: example.content,
            },
          ],
        });

        expect(result.diagnostics).toEqual([]);
        expect(result.valid).toBe(true);
        expect(result.passed).toBe(true);
      });

      it('fails every Step asking for new or changed text when pasted into learner files', () => {
        const { asset } = loadConfigAsset(spec.assetRelPath);
        const example = asset.finished_example!;

        for (const check of spec.stepsThatMustFailOnPaste) {
          const filesById: Record<string, string> = {};
          for (const tab of asset.tabs) {
            filesById[tab.id] = check.targetTabIds.includes(tab.id)
              ? example.content
              : tab.content;
          }

          const result = validateConfigFiles({
            files: filesById,
            tabs: asset.tabs.map((tab) => ({
              id: tab.id,
              label: tab.label,
              path: tab.path,
              format: tab.file_kind,
              fileKind: tab.file_kind,
              language: tab.language,
            })),
            validationRules: asset.validation_rules,
            exerciseSteps: asset.steps,
            beatId: check.beatId,
          });

          expect(
            result.passed,
            `Expected ${spec.lessonCode} Step ${check.stepNumber} (${check.beatId}) to FAIL when pasting into [${check.targetTabIds.join(', ')}]`
          ).toBe(false);
          expect(result.valid).toBe(false);
        }
      });
    });
  }

  it('leaves 3.2.2 workspace inspector without a finished_example and updates 3.1.2 Step 3 wording to "your two files"', () => {
    const workspaceAsset = loadConfigAsset(
      'content/assets/domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml'
    ).asset;
    expect(workspaceAsset.finished_example).toBeUndefined();

    const lesson312 = LessonSchema.parse(
      parseYaml(
        fs.readFileSync(
          path.resolve(process.cwd(), 'content/lessons/domain-3/topic-3-1-lesson-2.yaml'),
          'utf8'
        )
      )
    );
    const step3 = lesson312.teaching_beats.find((beat) => beat.beat_id === 'beat_3_glob_precision');
    expect(step3).toBeDefined();
    expect(step3!.learner.try_it).toContain('your two files');
    expect(step3!.learner.try_it).not.toMatch(/\b(?:both (?:config |rule )?tabs|each tab)\b/i);
    expect(step3!.learner.opener).toContain('your two files');
    expect(step3!.learner.opener).not.toMatch(/\b(?:both (?:config |rule )?tabs|each tab)\b/i);
  });
});
