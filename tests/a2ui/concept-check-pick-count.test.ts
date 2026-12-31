import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse as parseYaml } from 'yaml';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import { compileConceptCheckSurface } from '@/lib/a2ui/server-compiler';
import { computeWidgetAssetSha256 } from '@/lib/content/hash';
import { ConceptCheckAssetSchema } from '@/lib/content/schemas';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

function makeBaseMultiSelectAsset(overrides: Record<string, unknown> = {}) {
  return {
    asset_id: 'asset_cc_multi_pick_test',
    lesson_id: 'topic-1-1-lesson-1',
    widget_kind: 'concept_check' as const,
    title: 'Loop exit controls',
    task_statement_ids: ['1.1'],
    source_refs: [
      {
        ref_type: 'doc_slug' as const,
        ref_value: 'platform/define-tools',
        scope_constraint: 'standard' as const,
      },
    ],
    check_id: 'cc_multi_pick_test',
    check_kind: 'multi_select' as const,
    prompt_markdown: 'Which controls stop runaway tool loops?',
    options: [
      { option_id: 'opt_k7m2a1', label: 'Cap tool turns per run' },
      { option_id: 'opt_k7m2b2', label: 'Ignore tool errors' },
      { option_id: 'opt_k7m2c3', label: 'Set a clear stop condition' },
      { option_id: 'opt_k7m2d4', label: 'Retry forever on timeout' },
    ],
    server_only: {
      correct_option_ids: ['opt_k7m2a1', 'opt_k7m2c3'],
      explanation_summary: 'Caps and explicit stop conditions bound loop execution.',
      per_option_rationales: {
        opt_k7m2a1: 'Bounds total iterations.',
        opt_k7m2b2: 'Swallowing errors hides failures.',
        opt_k7m2c3: 'Gives the loop a clean exit.',
        opt_k7m2d4: 'Unbounded retries cause loops.',
      },
      grading_source_refs: [
        {
          ref_type: 'doc_slug' as const,
          ref_value: 'platform/define-tools',
          scope_constraint: 'standard' as const,
        },
      ],
    },
    ...overrides,
  };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&apos;|&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderConceptCheckHtml(
  surfaceId: string,
  createSurfaceMessage: Record<string, unknown>,
  options?: { isLessonQuiz?: boolean }
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onRevealConceptAnswer: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            isLessonQuiz: options?.isLessonQuiz,
          },
        },
        React.createElement(ConceptCheckView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

describe('Issue #226 Part A — Lesson ConceptCheck pick_count (2 or 3)', () => {
  describe('ConceptCheckAssetSchema validation and hash invariance', () => {
    it('accepts pick_count 2 and 3 on multi_select when distinct correct_option_ids match', () => {
      const pick2 = ConceptCheckAssetSchema.safeParse(
        makeBaseMultiSelectAsset({ pick_count: 2 })
      );
      expect(pick2.success).toBe(true);
      if (pick2.success) {
        expect(pick2.data.pick_count).toBe(2);
      }

      const pick3 = ConceptCheckAssetSchema.safeParse(
        makeBaseMultiSelectAsset({
          pick_count: 3,
          server_only: {
            correct_option_ids: ['opt_k7m2a1', 'opt_k7m2b2', 'opt_k7m2c3'],
            explanation_summary: 'Three controls apply.',
            per_option_rationales: {
              opt_k7m2a1: 'First control.',
              opt_k7m2b2: 'Second control.',
              opt_k7m2c3: 'Third control.',
              opt_k7m2d4: 'Not a control.',
            },
            grading_source_refs: [
              {
                ref_type: 'doc_slug' as const,
                ref_value: 'platform/define-tools',
                scope_constraint: 'standard' as const,
              },
            ],
          },
        })
      );
      expect(pick3.success).toBe(true);
      if (pick3.success) {
        expect(pick3.data.pick_count).toBe(3);
      }
    });

    it('rejects pick_count on single_choice and spot_the_bug', () => {
      for (const checkKind of ['single_choice', 'spot_the_bug'] as const) {
        const validBase = makeBaseMultiSelectAsset({
          check_kind: checkKind,
          ...(checkKind === 'spot_the_bug' ? { code_snippet: 'const x = 1;' } : {}),
          server_only: {
            correct_option_ids: ['opt_k7m2a1'],
            explanation_summary: 'Only one option is right here.',
            per_option_rationales: {
              opt_k7m2a1: 'This option correctly handles the case.',
              opt_k7m2b2: 'This option misses the main guard.',
              opt_k7m2c3: 'This option introduces a regression.',
              opt_k7m2d4: 'This option leaves the loop unbounded.',
            },
            grading_source_refs: [
              {
                ref_type: 'doc_slug' as const,
                ref_value: 'platform/define-tools',
                scope_constraint: 'standard' as const,
              },
            ],
          },
        });
        expect(ConceptCheckAssetSchema.safeParse(validBase).success).toBe(true);

        const withPickCount = ConceptCheckAssetSchema.safeParse({
          ...validBase,
          pick_count: 2,
        });
        expect(withPickCount.success).toBe(false);
        if (!withPickCount.success) {
          expect(withPickCount.error.issues.some((i) => i.path.includes('pick_count'))).toBe(true);
        }
      }
    });

    it('rejects pick_count values other than 2 or 3', () => {
      for (const badValue of [0, 1, 4, -2, 2.5, null, '2']) {
        const res = ConceptCheckAssetSchema.safeParse(
          makeBaseMultiSelectAsset({ pick_count: badValue })
        );
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.some((i) => i.path.includes('pick_count'))).toBe(true);
        }
      }
    });

    it('rejects pick_count when it does not match the number of distinct right options', () => {
      const baseServerOnly = makeBaseMultiSelectAsset().server_only;

      const tooFew = ConceptCheckAssetSchema.safeParse(
        makeBaseMultiSelectAsset({
          pick_count: 3,
          server_only: {
            ...baseServerOnly,
            correct_option_ids: ['opt_k7m2a1', 'opt_k7m2c3'],
          },
        })
      );
      expect(tooFew.success).toBe(false);
      if (!tooFew.success) {
        expect(tooFew.error.issues.some((i) => i.path.includes('pick_count'))).toBe(true);
      }

      const tooMany = ConceptCheckAssetSchema.safeParse(
        makeBaseMultiSelectAsset({
          pick_count: 2,
          server_only: {
            ...baseServerOnly,
            correct_option_ids: ['opt_k7m2a1', 'opt_k7m2b2', 'opt_k7m2c3'],
          },
        })
      );
      expect(tooMany.success).toBe(false);
      if (!tooMany.success) {
        expect(tooMany.error.issues.some((i) => i.path.includes('pick_count'))).toBe(true);
      }

      const duplicateCorrectIds = ConceptCheckAssetSchema.safeParse(
        makeBaseMultiSelectAsset({
          pick_count: 2,
          server_only: {
            ...baseServerOnly,
            correct_option_ids: ['opt_k7m2a1', 'opt_k7m2a1'],
          },
        })
      );
      expect(duplicateCorrectIds.success).toBe(false);
      if (!duplicateCorrectIds.success) {
        expect(duplicateCorrectIds.error.issues.some((i) => i.path.includes('pick_count'))).toBe(
          true
        );
      }
    });

    it('preserves exact content hash and omits pick_count key when pick_count is omitted', () => {
      const rawLegacy = makeBaseMultiSelectAsset();
      const parsed = ConceptCheckAssetSchema.parse(rawLegacy);
      expect(Object.prototype.hasOwnProperty.call(parsed, 'pick_count')).toBe(false);
      expect(computeWidgetAssetSha256(parsed)).toBe(computeWidgetAssetSha256(rawLegacy));
    });
  });

  describe('compileConceptCheckSurface and ConceptCheckView rendering', () => {
    const baseCompileInput = {
      surfaceId: 'cc_pick_surface',
      checkId: 'cc_pick_test',
      examDomain: 'D1',
      taskStatement: '1.1',
      prompt: 'Which controls stop runaway loops?',
      checkKind: 'multi_select' as const,
      options: [
        { id: 'opt_k7m2a1', label: 'Cap tool turns per run' },
        { id: 'opt_k7m2b2', label: 'Ignore errors' },
        { id: 'opt_k7m2c3', label: 'Add a clear stop condition' },
        { id: 'opt_k7m2d4', label: 'Retry forever' },
      ],
      correctOptionIds: ['opt_k7m2a1', 'opt_k7m2c3'],
      rationale: 'Caps and stop conditions keep loops bounded.',
      citationIndices: [1],
    };

    it('renders "Choose 2 answers." when pickCount is 2 (inline and lesson quiz)', () => {
      const compiled = compileConceptCheckSurface({
        ...baseCompileInput,
        pickCount: 2,
      });
      expect(compiled.state.pickCount).toBe(2);

      const inlineHtml = renderConceptCheckHtml(compiled.surfaceId, compiled.createSurfaceMessage);
      expect(inlineHtml).toContain('Choose 2 answers.');
      expect(inlineHtml).not.toContain('Select all that apply');
      expect(
        checkLearnerStringForBannedTerms({
          text: stripTags(inlineHtml),
          followedByInterpolation: false,
        })
      ).toEqual([]);

      const quizHtml = renderConceptCheckHtml(compiled.surfaceId, compiled.createSurfaceMessage, {
        isLessonQuiz: true,
      });
      expect(quizHtml).toContain('Choose 2 answers.');
      expect(quizHtml).not.toContain('Select all that apply');
    });

    it('renders "Choose 3 answers." when pickCount is 3 (inline and lesson quiz)', () => {
      const compiled = compileConceptCheckSurface({
        ...baseCompileInput,
        correctOptionIds: ['opt_k7m2a1', 'opt_k7m2b2', 'opt_k7m2c3'],
        pickCount: 3,
      });
      expect(compiled.state.pickCount).toBe(3);

      const inlineHtml = renderConceptCheckHtml(compiled.surfaceId, compiled.createSurfaceMessage);
      expect(inlineHtml).toContain('Choose 3 answers.');
      expect(inlineHtml).not.toContain('Select all that apply');
      expect(
        checkLearnerStringForBannedTerms({
          text: stripTags(inlineHtml),
          followedByInterpolation: false,
        })
      ).toEqual([]);

      const quizHtml = renderConceptCheckHtml(compiled.surfaceId, compiled.createSurfaceMessage, {
        isLessonQuiz: true,
      });
      expect(quizHtml).toContain('Choose 3 answers.');
      expect(quizHtml).not.toContain('Select all that apply');
    });

    it('preserves "Select all that apply" and omits pickCount keys when pickCount is omitted', () => {
      const compiled = compileConceptCheckSurface(baseCompileInput);
      expect(Object.prototype.hasOwnProperty.call(compiled.state, 'pickCount')).toBe(false);
      const rootComponent = (
        compiled.createSurfaceMessage.createSurface as { components: Record<string, unknown>[] }
      ).components[0];
      expect(Object.prototype.hasOwnProperty.call(rootComponent, 'pickCount')).toBe(false);

      const html = renderConceptCheckHtml(compiled.surfaceId, compiled.createSurfaceMessage);
      expect(html).toContain('Select all that apply');
      expect(html).not.toContain('Choose 2 answers.');
      expect(html).not.toContain('Choose 3 answers.');
    });

    it('rejects invalid pickCount combinations in compileConceptCheckSurface', () => {
      expect(() =>
        compileConceptCheckSurface({
          ...baseCompileInput,
          checkKind: 'single_choice',
          answerKey: 'opt_k7m2a1',
          correctOptionIds: undefined,
          pickCount: 2,
        })
      ).toThrow(/multi_select/i);

      expect(() =>
        compileConceptCheckSurface({
          ...baseCompileInput,
          correctOptionIds: ['opt_k7m2a1', 'opt_k7m2c3'],
          pickCount: 3,
        })
      ).toThrow(/distinct correct option ids/i);

      expect(() =>
        compileConceptCheckSurface({
          ...baseCompileInput,
          correctOptionIds: ['opt_k7m2a1', 'opt_k7m2a1'],
          pickCount: 2,
        })
      ).toThrow(/distinct correct option ids/i);

      expect(() =>
        compileConceptCheckSurface({
          ...baseCompileInput,
          pickCount: 4 as unknown as 2,
        })
      ).toThrow(/must be 2 or 3/i);
    });
  });

  describe('Author guide documentation and example', () => {
    it('documents pick_count rules, copy examples, and a schema-valid YAML example in Section 5.7', async () => {
      const guide = await fs.readFile(
        path.resolve(process.cwd(), 'docs/teaching-widgets-author-guide.md'),
        'utf8'
      );
      expect(guide).toContain('### 5.7 Lesson Concept Checks with `pick_count`');
      expect(guide).toContain('Choose 2 answers.');
      expect(guide).toContain('Choose 3 answers.');
      expect(guide).toContain('Select all that apply');

      const sectionIdx = guide.indexOf('### 5.7 Lesson Concept Checks with `pick_count`');
      const section = guide.slice(sectionIdx);
      const yamlMatch = section.match(/```yaml\n([\s\S]*?)```/);
      expect(yamlMatch).not.toBeNull();

      const parsedYaml = parseYaml(yamlMatch![1]);
      const validated = ConceptCheckAssetSchema.safeParse(parsedYaml);
      expect(validated.success).toBe(true);
      if (validated.success) {
        expect(validated.data.check_kind).toBe('multi_select');
        expect(validated.data.pick_count).toBe(2);
      }
    });
  });
});
