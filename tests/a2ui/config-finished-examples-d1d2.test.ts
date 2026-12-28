import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import {
  countFinishedExampleWords,
  FINISHED_EXAMPLE_MAX_ANNOTATIONS,
  FINISHED_EXAMPLE_MAX_LINE_LENGTH,
  FINISHED_EXAMPLE_MAX_LINES,
  FINISHED_EXAMPLE_MAX_NOTE_WORDS,
  FINISHED_EXAMPLE_MIN_ANNOTATIONS,
  splitFinishedExampleLines,
} from '@/lib/a2ui/finished-example';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import {
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromAssetYaml,
} from '../helpers/learner-copy-scanner';

const D1_D2_FINISHED_EXAMPLE_ASSETS = [
  {
    exercise: '1.2.3',
    relPath: 'content/assets/domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    domain: 1,
  },
  {
    exercise: '1.3.2',
    relPath: 'content/assets/domain-1/asset_d1_t3_l2_hooks_config.yaml',
    domain: 1,
  },
  {
    exercise: '2.1.1 Step 1',
    relPath: 'content/assets/domain-2/asset_d2_t1_l1_description_inspector.yaml',
    domain: 2,
  },
  {
    exercise: '2.1.1 Steps 2–3',
    relPath: 'content/assets/domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    domain: 2,
  },
  {
    exercise: '2.3.1',
    relPath: 'content/assets/domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    domain: 2,
  },
] as const;

function loadConfigAsset(relPath: string) {
  const fullPath = path.resolve(process.cwd(), relPath);
  const rawYaml = fs.readFileSync(fullPath, 'utf8');
  const parsed = WidgetAssetSchema.parse(parseYaml(rawYaml));
  if (parsed.widget_kind !== 'config_inspector') {
    throw new Error(`Expected config_inspector asset at ${relPath}`);
  }
  return { rawYaml, asset: parsed };
}

describe('Ticket #172 — Domains 1 & 2 finished examples', () => {
  for (const entry of D1_D2_FINISHED_EXAMPLE_ASSETS) {
    describe(`${entry.exercise} (${entry.relPath})`, () => {
      it('parses with WidgetAssetSchema and satisfies line, length, annotation, and scanner bounds', () => {
        const { rawYaml, asset } = loadConfigAsset(entry.relPath);
        const fe = asset.finished_example;
        expect(fe).toBeDefined();
        if (!fe) return;

        expect(fe.company_line.length).toBeGreaterThan(0);
        expect(fe.company_line.length).toBeLessThanOrEqual(160);
        expect(fe.company_line).not.toMatch(/[\r\n]/);

        const lines = splitFinishedExampleLines(fe.content);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        expect(lines.length).toBeLessThanOrEqual(FINISHED_EXAMPLE_MAX_LINES);
        for (const [idx, line] of lines.entries()) {
          expect(
            line.length,
            `${entry.exercise} line ${idx + 1} exceeds ${FINISHED_EXAMPLE_MAX_LINE_LENGTH} chars: ${line}`
          ).toBeLessThanOrEqual(FINISHED_EXAMPLE_MAX_LINE_LENGTH);
        }

        expect(fe.annotations.length).toBeGreaterThanOrEqual(FINISHED_EXAMPLE_MIN_ANNOTATIONS);
        expect(fe.annotations.length).toBeLessThanOrEqual(FINISHED_EXAMPLE_MAX_ANNOTATIONS);

        const seenLines = new Set<number>();
        for (const ann of fe.annotations) {
          expect(ann.line).toBeGreaterThanOrEqual(1);
          expect(ann.line).toBeLessThanOrEqual(lines.length);
          expect(seenLines.has(ann.line)).toBe(false);
          seenLines.add(ann.line);
          const wordCount = countFinishedExampleWords(ann.note);
          expect(
            wordCount,
            `${entry.exercise} line ${ann.line} note has ${wordCount} words (> ${FINISHED_EXAMPLE_MAX_NOTE_WORDS})`
          ).toBeLessThanOrEqual(FINISHED_EXAMPLE_MAX_NOTE_WORDS);
        }

        const extracted = extractLearnerStringsFromAssetYaml(entry.relPath, rawYaml);
        const bannedHits = extracted.flatMap((item) =>
          checkLearnerStringForBannedTerms(item).map(
            (rule) => `${item.file}:${item.line}: ${rule}`
          )
        );
        expect(bannedHits).toEqual([]);

        if (entry.domain === 2) {
          const d2Strings = [
            fe.company_line,
            fe.path,
            fe.content,
            ...fe.annotations.map((a) => a.note),
          ];
          for (const str of d2Strings) {
            expect(str).not.toMatch(/\btokens?\b/i);
          }
        }
      });

      it('passes validateConfigFiles cleanly for its own file_kind (zero errors and zero warnings)', () => {
        const { asset } = loadConfigAsset(entry.relPath);
        const fe = asset.finished_example!;
        const result = validateConfigFiles({
          files: [
            {
              fileId: 'finished_example',
              path: fe.path,
              format: fe.file_kind,
              content: fe.content,
            },
          ],
        });
        expect(result.valid).toBe(true);
        expect(result.passed).toBe(true);
        expect(
          result.diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warning')
        ).toEqual([]);
      });

      it('fails every Step when pasted into any learner tab (starter or repaired sibling)', () => {
        const { asset } = loadConfigAsset(entry.relPath);
        const fe = asset.finished_example!;
        const tabs = asset.tabs.map((tab) => ({
          id: tab.id,
          label: tab.label,
          path: tab.path,
          fileKind: tab.file_kind,
          language: tab.language,
          content: tab.content,
          referenceContent: tab.reference_content,
        }));
        const steps = asset.steps ?? [];
        expect(steps.length).toBeGreaterThan(0);

        const starterFiles: Record<string, string> = {};
        const referenceFiles: Record<string, string> = {};
        for (const tab of asset.tabs) {
          starterFiles[tab.id] = tab.content;
          referenceFiles[tab.id] =
            tab.reference_content ?? asset.reference_solution?.[tab.id] ?? tab.content;
        }

        for (const step of steps) {
          // 1) Paste into each individual tab over starter files
          for (const tab of asset.tabs) {
            const pastedOverStarter = { ...starterFiles, [tab.id]: fe.content };
            const res = validateConfigFiles({
              files: pastedOverStarter,
              tabs,
              referenceFiles,
              validationRules: asset.validation_rules,
              exerciseSteps: steps,
              beatId: step.beat_id,
            });
            expect(
              res.passed,
              `${entry.exercise} ${step.beat_id} unexpectedly passed when pasting finished_example into starter tab "${tab.id}"`
            ).toBe(false);
          }

          // 2) Paste into each individual tab even when sibling tabs already hold reference solutions
          for (const tab of asset.tabs) {
            const pastedOverRef = { ...referenceFiles, [tab.id]: fe.content };
            const res = validateConfigFiles({
              files: pastedOverRef,
              tabs,
              referenceFiles,
              validationRules: asset.validation_rules,
              exerciseSteps: steps,
              beatId: step.beat_id,
            });
            expect(
              res.passed,
              `${entry.exercise} ${step.beat_id} unexpectedly passed when pasting finished_example into "${tab.id}" with repaired siblings`
            ).toBe(false);
          }

          // 3) Paste into all tabs at once
          const pastedAll: Record<string, string> = {};
          for (const tab of asset.tabs) {
            pastedAll[tab.id] = fe.content;
          }
          const resAll = validateConfigFiles({
            files: pastedAll,
            tabs,
            referenceFiles,
            validationRules: asset.validation_rules,
            exerciseSteps: steps,
            beatId: step.beat_id,
          });
          expect(
            resAll.passed,
            `${entry.exercise} ${step.beat_id} unexpectedly passed when pasting finished_example into all tabs`
          ).toBe(false);
        }
      });
    });
  }

  it('meets exercise-specific requirements for 1.3.2, 2.1.1 Step 1, 2.1.1 Steps 2–3, and 2.3.1', () => {
    // 1.3.2: ${CLAUDE_PROJECT_DIR}/ and "onFailure": "block"
    const hooksEx = loadConfigAsset('content/assets/domain-1/asset_d1_t3_l2_hooks_config.yaml')
      .asset.finished_example!;
    expect(hooksEx.path).toBe('.claude/settings.json');
    expect(hooksEx.content).toContain('${CLAUDE_PROJECT_DIR}/');
    expect(hooksEx.content).toContain('"onFailure": "block"');
    const parsedHooks = JSON.parse(hooksEx.content) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<Record<string, unknown>> }> };
    };
    expect(parsedHooks.hooks.PreToolUse[0].hooks[0].onFailure).toBe('block');

    // 2.1.1 Step 1: path tools/book_room.md with example request, edge case, and input_examples
    const descEx = loadConfigAsset(
      'content/assets/domain-2/asset_d2_t1_l1_description_inspector.yaml'
    ).asset.finished_example!;
    expect(descEx.path).toBe('tools/book_room.md');
    expect(descEx.content).toMatch(/Example request:/i);
    expect(descEx.content).toMatch(/Edge case:/i);
    expect(descEx.content).toContain('"input_examples"');

    // 2.1.1 Steps 2–3: required company_line sentence + valid strict tool_schema_json
    const schemaEx = loadConfigAsset(
      'content/assets/domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml'
    ).asset.finished_example!;
    expect(schemaEx.company_line).toContain('A real description is longer, as in Step 1.');
    const parsedTool = JSON.parse(schemaEx.content) as {
      name: string;
      description: string;
      strict: boolean;
      input_schema: {
        type: string;
        properties: Record<string, unknown>;
        required: string[];
        additionalProperties: boolean;
      };
    };
    expect(parsedTool.strict).toBe(true);
    expect(parsedTool.input_schema.type).toBe('object');
    expect(parsedTool.input_schema.additionalProperties).toBe(false);
    expect(parsedTool.input_schema.required.length).toBeGreaterThan(0);

    // Cross-check that Step 1's input_examples objects conform to Step 2–3's book_room schema
    const jsonFenceMatch = descEx.content.match(/```json\n([\s\S]*?)\n```/);
    expect(jsonFenceMatch).not.toBeNull();
    const parsedExamplesWrapper = JSON.parse(`{${jsonFenceMatch![1]}}`) as {
      input_examples: Array<Record<string, unknown>>;
    };
    const examples = parsedExamplesWrapper.input_examples;
    expect(examples.length).toBeGreaterThanOrEqual(1);
    const allowedKeys = new Set(Object.keys(parsedTool.input_schema.properties));
    for (const ex of examples) {
      for (const reqKey of parsedTool.input_schema.required) {
        expect(ex).toHaveProperty(reqKey);
      }
      for (const key of Object.keys(ex)) {
        expect(allowedKeys.has(key)).toBe(true);
      }
    }

    // 2.3.1: .mcp.json using ${ENV_VAR} expansion
    const mcpEx = loadConfigAsset(
      'content/assets/domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml'
    ).asset.finished_example!;
    expect(mcpEx.path).toBe('.mcp.json');
    expect(mcpEx.content).toMatch(/\$\{[A-Z0-9_]+/);
    const parsedMcp = JSON.parse(mcpEx.content) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(parsedMcp.mcpServers).length).toBeGreaterThanOrEqual(1);
  });
});
