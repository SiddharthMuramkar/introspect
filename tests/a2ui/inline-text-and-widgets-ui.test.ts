import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import yaml from 'yaml';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import {
  ArchitectureDiagramView,
  computeDagLayers,
} from '@/components/a2ui/widgets/ArchitectureDiagram';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import {
  ConfigInspectorView,
  runConfigValidationRpc,
} from '@/components/a2ui/widgets/ConfigInspector';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import { InlineText } from '@/components/a2ui/widgets/shared';
import { CitationText } from '@/components/lesson/CitationText';
import { LessonEndScreen } from '@/components/lesson/LessonQuizPanel';
import {
  applyAllowlistedPatch,
  applyLearnerDraftMerge,
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileDebriefSummarySurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import {
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
} from '@/lib/a2ui/simulations';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
  walkCourseYamlFiles,
} from '../helpers/course-registry';

function renderWidgetHtml(
  compiled: { surfaceId: string; createSurfaceMessage: Record<string, unknown> },
  View: React.ComponentType<{ context: ComponentContext }>
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
          },
        },
        React.createElement(View, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

describe('InlineText, CitationText, and LessonEndScreen inline formatting', () => {
  it('InlineText parses `code` first then **bold** without matching globstars or raw HTML', () => {
    const html1 = renderToStaticMarkup(
      React.createElement(InlineText, {
        text: 'Use **two** specialized `AgentDefinition` entries for **Stage 1: Scope**.',
      })
    );
    expect(html1).toContain('<strong>two</strong>');
    expect(html1).toContain('<code');
    expect(html1).toContain('AgentDefinition</code>');
    expect(html1).toContain('<strong>Stage 1: Scope</strong>');

    // Glob literals inside and outside backticks must NOT be misparsed as bold/italic
    const html2 = renderToStaticMarkup(
      React.createElement(InlineText, {
        text: 'Watch `**/*` and db/migrations/**/*.sql and a/**/b/**/c and 2 * 3 * 4.',
      })
    );
    expect(html2).not.toContain('<strong>');
    expect(html2).not.toContain('<em>');
    expect(html2).toContain('**/*</code>');
    expect(html2).toContain('db/migrations/**/*.sql');
    expect(html2).toContain('a/**/b/**/c');
    expect(html2).toContain('2 * 3 * 4');

    // Safe *italic* works without matching globs
    const html3 = renderToStaticMarkup(
      React.createElement(InlineText, {
        text: 'Check *before* editing services/*/routes/*.ts.',
      })
    );
    expect(html3).toContain('<em>before</em>');
    expect(html3).toContain('services/*/routes/*.ts');
  });

  it('CitationText and InlineText properly wrap backtick code spans (including `*` inside backticks) in **bold** and *italic* while preserving Bash(*) and ".*" wildcards', () => {
    const sample =
      'Configure **`.claude/rules/*.md`**, **`Glob`**, *`.claude/rules/*.md`*, and **`deny` first, then `ask`, then `allow`**; never leave Bash(*) or Bash(*) or matcher ".*" or ".*" or **/* or db/migrations/**/*.sql or services/*/routes/*.ts or a/**/b/**/c or 2 * 3 * 4 unguarded.';

    const citHtml = renderToStaticMarkup(
      React.createElement(CitationText, {
        text: sample,
        citations: [],
        onOpenCitation: () => {},
      })
    );
    expect(citHtml).toContain('<strong><code>.claude/rules/*.md</code></strong>');
    expect(citHtml).toContain('<strong><code>Glob</code></strong>');
    expect(citHtml).toContain('<em><code>.claude/rules/*.md</code></em>');
    expect(citHtml).toContain(
      '<strong><code>deny</code> first, then <code>ask</code>, then <code>allow</code></strong>'
    );
    expect(citHtml).toContain('Bash(*) or Bash(*)');
    expect(citHtml).toContain('&quot;.*&quot; or &quot;.*&quot;');
    expect(citHtml).toContain('**/*');
    expect(citHtml).toContain('db/migrations/**/*.sql');
    expect(citHtml).toContain('services/*/routes/*.ts');
    expect(citHtml).toContain('a/**/b/**/c');
    expect(citHtml).toContain('2 * 3 * 4');
    const citNoCode = citHtml
      .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, '')
      .replace(/<[^>]+>/g, '');
    expect(citNoCode).not.toContain('`');
    expect(citNoCode.replace(/\*\*\/|\/\*\*/g, '')).not.toContain('**');

    const inlineHtml = renderToStaticMarkup(
      React.createElement(InlineText, { text: sample })
    );
    expect(inlineHtml).toMatch(/<strong><code\b[^>]*>\.claude\/rules\/\*\.md<\/code><\/strong>/);
    expect(inlineHtml).toMatch(/<strong><code\b[^>]*>Glob<\/code><\/strong>/);
    expect(inlineHtml).toMatch(/<em><code\b[^>]*>\.claude\/rules\/\*\.md<\/code><\/em>/);
    expect(inlineHtml).toMatch(
      /<strong><code\b[^>]*>deny<\/code> first, then <code\b[^>]*>ask<\/code>, then <code\b[^>]*>allow<\/code><\/strong>/
    );
    expect(inlineHtml).toContain('Bash(*) or Bash(*)');
    expect(inlineHtml).toContain('&quot;.*&quot; or &quot;.*&quot;');
    expect(inlineHtml).toContain('**/*');
    expect(inlineHtml).toContain('db/migrations/**/*.sql');
    expect(inlineHtml).toContain('services/*/routes/*.ts');
    expect(inlineHtml).toContain('a/**/b/**/c');
    expect(inlineHtml).toContain('2 * 3 * 4');
    const inlineNoCode = inlineHtml
      .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, '')
      .replace(/<[^>]+>/g, '');
    expect(inlineNoCode).not.toContain('`');
    expect(inlineNoCode.replace(/\*\*\/|\/\*\*/g, '')).not.toContain('**');
  });

  it('Full-corpus markdown rendering gate across all registered courses: zero raw backticks or unparsed ** / *word* emphasis across every beat explain, try_it, and quiz asset', () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    const leaks: string[] = [];
    let renderedCount = 0;
    let verifiedTopic32Beat4 = false;
    let checkedCcarF = false;

    const assertRenderedClean = (label: string, html: string) => {
      renderedCount += 1;
      // Strip fenced <pre>...</pre> and inline <code>...</code> inner text, then remaining HTML tags
      const plain = html
        .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, ' ')
        .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;|&#39;/g, "'");

      if (plain.includes('`')) {
        leaks.push(`${label}: raw backtick leaked -> ${JSON.stringify(plain)}`);
      }
      // Allow literal un-backticked globstars (**/* or /**/) while catching any unparsed **
      const withoutGlobstars = plain.replace(/\*\*\/|\/\*\*/g, '');
      if (withoutGlobstars.includes('**')) {
        leaks.push(`${label}: raw ** leaked -> ${JSON.stringify(plain)}`);
      }
      if (
        /(?<![/*A-Za-z0-9.])\*[^\s*/`)\]}.,;:"'!?](?:[^*\n]*?[^\s*/`(\[{])?\*(?![/*A-Za-z0-9])/.test(
          plain
        )
      ) {
        leaks.push(`${label}: raw *word* emphasis leaked -> ${JSON.stringify(plain)}`);
      }
    };

    for (const course of courses) {
      if (course.examCode === 'ccar-f') checkedCcarF = true;
      const paths = resolveCourseSweepPaths(course);
      const lessonFiles = walkCourseYamlFiles(paths.lessonsDir);
      expect(lessonFiles, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount
      );

      const assetFiles = walkCourseYamlFiles(paths.assetsDir);
      const assetById = new Map<string, Record<string, unknown>>();
      for (const af of assetFiles) {
        const parsed = yaml.parse(fs.readFileSync(af, 'utf8')) as Record<string, unknown> | null;
        if (parsed && typeof parsed.asset_id === 'string') {
          assetById.set(parsed.asset_id, parsed);
        }
      }

      for (const lf of lessonFiles) {
        const lesson = yaml.parse(fs.readFileSync(lf, 'utf8')) as {
          lesson_id: string;
          teaching_beats?: Array<{
            beat_id: string;
            learner?: { explain?: string; try_it?: string };
          }>;
          quiz_asset_ids?: string[];
        };

        for (const beat of lesson.teaching_beats ?? []) {
          if (typeof beat.learner?.explain === 'string') {
            const html = renderToStaticMarkup(
              React.createElement(CitationText, {
                text: beat.learner.explain,
                citations: [],
                onOpenCitation: () => {},
              })
            );
            if (
              course.examCode === 'ccar-f' &&
              lesson.lesson_id === 'topic-3-2-lesson-2' &&
              beat.beat_id === 'beat_4_pair_forked_audit_skill'
            ) {
              expect(html).toContain('<strong><code>.claude/rules/*.md</code></strong>');
              verifiedTopic32Beat4 = true;
            }
            assertRenderedClean(`${course.examCode}:${lesson.lesson_id}:${beat.beat_id}.explain`, html);
          }
          if (typeof beat.learner?.try_it === 'string') {
            const html = renderToStaticMarkup(
              React.createElement(InlineText, { text: beat.learner.try_it })
            );
            assertRenderedClean(`${course.examCode}:${lesson.lesson_id}:${beat.beat_id}.try_it`, html);
          }
        }

        for (const qid of lesson.quiz_asset_ids ?? []) {
          const asset = assetById.get(qid) as
            | {
                prompt_markdown?: string;
                options?: Array<{ option_id?: string; id?: string; label?: string }>;
                server_only?: {
                  explanation_summary?: string;
                  per_option_rationales?: Record<string, string>;
                };
              }
            | undefined;
          expect(
            asset,
            `Missing referenced quiz asset ${qid} in ${course.examCode}:${lesson.lesson_id}`
          ).toBeDefined();
          if (!asset) continue;

          if (typeof asset.prompt_markdown === 'string') {
            assertRenderedClean(
              `${course.examCode}:${qid}.prompt_markdown`,
              renderToStaticMarkup(React.createElement(InlineText, { text: asset.prompt_markdown }))
            );
          }
          for (const opt of asset.options ?? []) {
            if (typeof opt.label === 'string') {
              assertRenderedClean(
                `${course.examCode}:${qid}.option.${opt.option_id ?? opt.id}`,
                renderToStaticMarkup(React.createElement(InlineText, { text: opt.label }))
              );
            }
          }
          if (typeof asset.server_only?.explanation_summary === 'string') {
            assertRenderedClean(
              `${course.examCode}:${qid}.explanation_summary`,
              renderToStaticMarkup(
                React.createElement(InlineText, { text: asset.server_only.explanation_summary })
              )
            );
          }
          for (const [optId, rationale] of Object.entries(
            asset.server_only?.per_option_rationales ?? {}
          )) {
            if (typeof rationale === 'string') {
              assertRenderedClean(
                `${course.examCode}:${qid}.per_option_rationales.${optId}`,
                renderToStaticMarkup(React.createElement(InlineText, { text: rationale }))
              );
            }
          }
        }
      }
    }

    if (checkedCcarF) {
      expect(verifiedTopic32Beat4).toBe(true);
      expect(renderedCount).toBeGreaterThan(1000);
    } else {
      expect(renderedCount).toBeGreaterThan(0);
    }
    expect(leaks).toEqual([]);
  });

  it('CitationText renders bounded *italic* as <em> without breaking globs, multiplication, code, or citations', () => {
    const html = renderToStaticMarkup(
      React.createElement(CitationText, {
        text:
          'Claude stops when the code *looks* finished. Confirm a test fails *before* implementing [1]. Keep `db/**/*.ts` and a/**/b/**/c and 2 * 3 * 4 untouched.',
        citations: [
          {
            index: 1,
            chunkId: 'c1',
            docSlug: 'claude-code/best-practices',
            sectionKey: 'claude-code/best-practices#tdd',
            docTitle: 'Claude Code Best Practices',
            headingPath: 'TDD',
            citationUrl: 'https://code.claude.com/docs/en/best-practices',
            scopeStatus: 'in_scope',
            excerpt: 'Write failing tests first.',
            sourceStage: 'preload',
          },
        ],
        onOpenCitation: () => {},
      })
    );

    expect(html).toContain('<em>looks</em>');
    expect(html).toContain('<em>before</em>');
    expect(html).toContain('data-citation-index="1"');
    expect(html).toContain('<code>db/**/*.ts</code>');
    expect(html).toContain('a/**/b/**/c');
    expect(html).toContain('2 * 3 * 4');
    expect(html).not.toContain('*looks*');
    expect(html).not.toContain('*before*');
  });

  it('CitationText renders horizontal rules (---) as <hr/> and parses quoted italics and nested bold-italic cleanly', () => {
    const html = renderToStaticMarkup(
      React.createElement(CitationText, {
        text: [
          '**Retry fires *after* the damage.**',
          '',
          '---',
          '',
          'Your pick: A — *"Stop on non-empty text."* [1]',
        ].join('\n'),
        citations: [
          {
            index: 1,
            chunkId: 'c1',
            docSlug: 'platform/handling-stop-reasons',
            sectionKey: 'platform/handling-stop-reasons#tool-use',
            docTitle: 'Handling Stop Reasons',
            headingPath: 'Tool use',
            citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
            scopeStatus: 'core',
            excerpt: 'Inspect stop_reason.',
            sourceStage: 'preload',
          },
        ],
        onOpenCitation: () => {},
      })
    );

    expect(html).toContain('<hr/>');
    expect(html).not.toContain('<p>---</p>');
    expect(html).toContain('<strong>Retry fires <em>after</em> the damage.</strong>');
    expect(html).toContain('<em><span class="prose-quote">&quot;Stop on non-empty text.&quot;</span></em>');
    const plain = html.replace(/<[^>]+>/g, '');
    expect(plain).not.toContain('*');
    expect(plain).not.toContain('---');
  });

  it('LessonEndScreen renders prompt and missed-item rationale via InlineText (no raw backticks)', () => {
    const cc = compileConceptCheckSurface({
      surfaceId: 'quiz_q1',
      useInlinePrefix: true,
      checkId: 'chk_q1',
      checkKind: 'single_choice',
      prompt: 'When does `PreToolUse` return `permissionDecision: "deny"`?',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'opt_a', label: 'Before tool execution' },
        { id: 'opt_b', label: 'After tool execution' },
      ],
      answerKey: 'opt_a',
      rationale: 'Use `PreToolUse` with `permissionDecision: "deny"` **before** side effects run.',
      citationIndices: [],
    });

    const surface: PersistedSurfaceDTO = {
      surfaceId: cc.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: cc.title,
      revision: 2,
      state: {
        ...cc.state,
        grading: {
          submissionId: 'sub_q1',
          selectedOptionId: 'opt_b',
          isCorrect: false,
          correctOptionId: 'opt_a',
          rationale:
            'Use `PreToolUse` with `permissionDecision: "deny"` **before** side effects run.',
          citationIndices: [],
          scoredAt: '2026-12-25T00:00:00Z',
        },
      },
      createSurfaceMessage: cc.createSurfaceMessage,
    };

    const html = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: [
          {
            questionIndex: 0,
            assetId: 'quiz_q1',
            surfaceId: cc.surfaceId,
            coversBeatId: 'beat_1',
            coversBeatIndex: 0,
            coversStepTitle: 'PreToolUse hooks',
          },
        ],
        surfaces: [surface],
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );

    expect(html).toContain('<code');
    expect(html).toContain('PreToolUse</code>');
    expect(html).toContain('<strong>before</strong>');
    expect(html).not.toContain('`PreToolUse`');
    expect(html).not.toContain('**before**');
  });

  it('ArchitectureDiagram computeDagLayers places post-loop synthesis output below returning subagents and renders InlineText on edge labels/endpoints', () => {
    const nodes = [
      { id: 'caller', label: 'Caller', role: 'User', detail: '' },
      { id: 'coordinator', label: 'Coordinator', role: 'Agent', detail: '' },
      { id: 'docs_agent', label: 'Docs Subagent', role: 'Agent', detail: '' },
      { id: 'code_agent', label: 'Code Subagent', role: 'Agent', detail: '' },
      { id: 'risk_agent', label: 'Risk Subagent', role: 'Agent', detail: '' },
      { id: 'brief_out', label: 'Synthesized Readiness Report', role: 'Output', detail: '' },
    ];
    const edges = [
      { id: 'e1', from: 'caller', to: 'coordinator', label: 'Task', kind: 'data', detail: '' },
      { id: 'e2', from: 'coordinator', to: 'docs_agent', label: 'Docs brief', kind: 'data', detail: '' },
      { id: 'e3', from: 'coordinator', to: 'code_agent', label: 'Code brief', kind: 'data', detail: '' },
      { id: 'e4', from: 'coordinator', to: 'risk_agent', label: 'Risk brief', kind: 'data', detail: '' },
      { id: 'e5', from: 'docs_agent', to: 'coordinator', label: 'Docs findings', kind: 'data', detail: '' },
      { id: 'e6', from: 'code_agent', to: 'coordinator', label: 'Code findings', kind: 'data', detail: '' },
      { id: 'e7', from: 'risk_agent', to: 'coordinator', label: 'Risk findings', kind: 'data', detail: '' },
      { id: 'e8', from: 'coordinator', to: 'brief_out', label: 'Merged report', kind: 'data', detail: '' },
    ];
    const layers = computeDagLayers(nodes, edges).map((layer) => layer.map((n) => n.id));
    expect(layers).toEqual([
      ['caller'],
      ['coordinator'],
      ['docs_agent', 'code_agent', 'risk_agent'],
      ['brief_out'],
    ]);

    const compiledSeq = compileArchitectureDiagramSurface({
      surfaceId: 'arch_inline_seq',
      title: 'Inline Sequence',
      layout: 'sequence',
      participants: [
        { id: 'a', label: 'Runner (`claude -p`)', role: 'agent' },
        { id: 'b', label: 'Gate (`--max-turns`)', role: 'policy' },
      ],
      messages: [
        { id: 'm1', from: 'a', to: 'b', label: 'Check `--max-turns`', kind: 'data', detail: 'Enforces `--max-turns` limit.' },
      ],
    });
    const html = renderWidgetHtml(compiledSeq, ArchitectureDiagramView);
    expect(html).toContain('claude -p</code>');
    expect(html).toContain('--max-turns</code>');
    expect(html).not.toContain('`claude -p`');
  });

  it('DebriefSummary visibly highlights highlightedTopicId patched by Tutor (widgets-runtime-F12)', () => {
    const summaryDto: DebriefSummaryDTO = {
      attemptId: 'att_hl_1',
      formId: 'tt-1-1',
      formKind: 'topic_test',
      formTitle: 'Topic 1.1 Test',
      topicId: 'topic-1-1',
      topicTitle: 'Agentic Loops',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      submittedAt: '2026-12-25T00:00:00Z',
      gradedAt: '2026-12-25T00:00:00Z',
      overallScore: {
        accuracyPct: 60,
        correctCount: 6,
        totalItems: 10,
        missedCount: 4,
        unansweredCount: 0,
        flaggedCount: 0,
        elapsedSeconds: 420,
        isPerfectScore: false,
      },
      masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
      topicBreakdown: [
        {
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'Agentic Loops',
          correct: 3,
          total: 5,
          accuracyPct: 60,
          belowThreshold: true,
        },
        {
          topicId: 'topic-1-2',
          domainId: 'd1',
          title: 'Subagents',
          correct: 5,
          total: 5,
          accuracyPct: 100,
          belowThreshold: false,
        },
      ],
      taskStatementBreakdown: [],
      itemChips: [],
      recommendedLessons: [],
      resultsUrl: '/attempts/att_hl_1/results',
      topicUrl: '/topics/topic-1-1',
      ungradedDrillsNote: DEBRIEF_UNGRADED_DRILLS_NOTE,
      serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
    };

    const compiled = compileDebriefSummarySurface(summaryDto);
    const patched = applyAllowlistedPatch(compiled.createSurfaceMessage, {
      highlightedTopicId: 'topic-1-2',
    });
    const html = renderWidgetHtml(
      { surfaceId: compiled.surfaceId, createSurfaceMessage: patched.nextCreateSurfaceMessage },
      DebriefSummaryView
    );
    expect(html).toContain('data-testid="debrief-topic-breakdown-topic-1-2"');
    expect(html).toContain('data-highlighted="true"');
    expect(html).toContain('Tutor focus');
  });

  it('ConfigInspector omits aria-pressed on role="tab", wires aria-controls/tabpanel, and shows warning styling when valid with warnings; ScenarioWalkthrough renders path-aware Decision range and InlineText; SimulationLab hides top stepper on hook_lifecycle config labs', () => {
    // 1. ConfigInspector ARIA tabs + warning-on-valid banner
    const compiledCfg = compileConfigInspectorSurface({
      surfaceId: 'cfg_aria_warn',
      title: 'Schema Lab',
      tabs: [
        { id: 't1', label: 'tool.json', fileKind: 'tool_schema_json', content: '{}' },
        { id: 't2', label: 'CLAUDE.md', fileKind: 'claude_md', content: '# Hi' },
      ],
    });
    const cfgState = (compiledCfg.createSurfaceMessage.createSurface as Record<string, unknown>).dataModel as {
      configInspector: Record<string, unknown>;
    };
    cfgState.configInspector.lastValidation = {
      valid: true,
      passed: true,
      summary: 'Validated 1 file: 0 errors, 2 warnings.',
    };
    cfgState.configInspector.diagnostics = [
      { fileId: 't1', filePath: 'tool.json', format: 'tool_schema_json', line: 1, severity: 'warning', code: 'W1', message: 'Warn 1' },
    ];
    const cfgHtml = renderWidgetHtml(compiledCfg, ConfigInspectorView);
    expect(cfgHtml).not.toMatch(/role="tab"[^>]*aria-pressed=/);
    expect(cfgHtml).toContain('aria-controls="cfg_aria_warn-panel-t1"');
    expect(cfgHtml).toContain('role="tabpanel"');
    expect(cfgHtml).toContain('aria-labelledby="cfg_aria_warn-tab-t1"');
    expect(cfgHtml).toContain('font-medium text-warn');
    expect(cfgHtml).not.toContain('font-medium text-ok');

    // 2. ScenarioWalkthrough path-aware progress & InlineText on titles
    const compiledScn = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_ui_test',
      title: 'Using `Plan Mode` safely',
      stages: [
        {
          stageId: 's1',
          title: 'Decision 1: `Read` vs `Edit`',
          prompt: 'Pick a workflow.',
          choices: [
            { choiceId: 'c1', label: 'Plan', consequence: 'ok', nextStageId: 's2' },
            { choiceId: 'c2', label: 'Direct', consequence: 'oops', nextStageId: null },
          ],
        },
        {
          stageId: 's2',
          title: 'Decision 2',
          prompt: 'Finish up.',
          choices: [
            { choiceId: 'c3', label: 'Verify', consequence: 'done', nextStageId: null },
            { choiceId: 'c4', label: 'Skip', consequence: 'risk', nextStageId: null },
          ],
        },
      ],
    });
    const scnHtml = renderWidgetHtml(compiledScn, ScenarioWalkthroughView);
    expect(scnHtml).toContain('Decision 1 of 1–2');
    expect(scnHtml).toContain('Plan Mode</code>');
    expect(scnHtml).toContain('Read</code>');
    expect(scnHtml).not.toContain('`Plan Mode`');

    // 3. SimulationLab hook_lifecycle with config hides top stepper and keeps Check rules as single primary CTA
    const compiledHook = compileSimulationLabSurface({
      surfaceId: 'sim_hook_ui',
      archetype: 'hook_lifecycle',
      title: 'Hook Policy Lab',
    });
    const hookHtml = renderWidgetHtml(compiledHook, SimulationLabView);
    expect(hookHtml).not.toContain('data-testid="simulation-machine-panel"');
    expect(hookHtml).toContain('Configure hook policy rules');
    expect(hookHtml).toContain('data-testid="sim-run-config-button"');
    expect(hookHtml).toContain('class="btn-primary"');
    expect((hookHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? []).length).toBe(1);

    // 4. ConceptCheck omits opt.detail pre-submit even if passed in raw state
    const compiledCc = compileConceptCheckSurface({
      surfaceId: 'cc_no_detail_ui',
      checkId: 'chk_no_detail',
      prompt: 'Pick one.',
      examDomain: 'D1',
      taskStatement: '1.1',
      options: [
        { id: 'A', label: 'Choice A', detail: 'HIDDEN_DETAIL_A' },
        { id: 'B', label: 'Choice B', detail: 'HIDDEN_DETAIL_B' },
      ],
      answerKey: 'A',
      rationale: 'Choice A is correct because reasons.',
      citationIndices: [],
    });
    const ccHtml = renderWidgetHtml(compiledCc, ConceptCheckView);
    expect(ccHtml).not.toContain('HIDDEN_DETAIL_A');
    expect(ccHtml).not.toContain('HIDDEN_DETAIL_B');
  });

  it('applyLearnerDraftMerge clears selectedOptionIds when selectedOptionId is set to null without selectedOptionIds', () => {
    const cc = compileConceptCheckSurface({
      surfaceId: 'cc_clear_sel',
      checkId: 'chk_clear_sel',
      prompt: 'Pick one.',
      examDomain: 'D1',
      taskStatement: '1.1',
      options: [
        { id: 'A', label: 'Choice A' },
        { id: 'B', label: 'Choice B' },
      ],
      answerKey: 'A',
      rationale: 'Choice A is correct.',
      citationIndices: [],
    });

    const selectedMsg = applyLearnerDraftMerge(cc.createSurfaceMessage, {
      selectedOptionId: 'A',
    });
    expect(extractSurfaceState(selectedMsg)).toMatchObject({
      selectedOptionId: 'A',
      selectedOptionIds: ['A'],
    });

    const clearedMsg = applyLearnerDraftMerge(selectedMsg, {
      selectedOptionId: null,
    });
    expect(extractSurfaceState(clearedMsg)).toMatchObject({
      selectedOptionId: null,
      selectedOptionIds: [],
    });

    const selectedAgainMsg = applyLearnerDraftMerge(clearedMsg, {
      selectedOptionId: 'B',
    });
    const whitespaceClearedMsg = applyLearnerDraftMerge(selectedAgainMsg, {
      selectedOptionId: '   ',
    });
    expect(extractSurfaceState(whitespaceClearedMsg)).toMatchObject({
      selectedOptionId: null,
      selectedOptionIds: [],
    });
  });

  it('hook_lifecycle scenario text formatting does not double-substitute $640 -> $500 with $policyLimitUsd', () => {
    const vars = {
      refundAmountUsd: 500,
      policyLimitUsd: 300,
      customerId: 'cust_7777',
      orderId: 'ord_1234',
    };
    const initial = createInitialSimulationMachineState('hook_lifecycle', { variables: vars });
    expect(initial.currentStateLabel).toBe('Refund ticket received ($500 > $300 cap)');

    const s1 = executeDeclarativeSimulationStep({
      archetype: 'hook_lifecycle',
      currentMachine: initial,
      initialVariables: vars,
      args: { action: 'step', event: 'verify_customer_identity' },
      submissionId: 'sub_fmt_1',
      nowIso: '2026-12-25T00:00:00Z',
    }).machine;
    const s2 = executeDeclarativeSimulationStep({
      archetype: 'hook_lifecycle',
      currentMachine: s1,
      initialVariables: vars,
      args: { action: 'step', event: 'normalize_order_post_tool_use' },
      submissionId: 'sub_fmt_2',
      nowIso: '2026-12-25T00:00:01Z',
    }).machine;

    const denyEvent = s2.availableEvents.find((e) => e.id === 'enforce_pretooluse_deny');
    expect(denyEvent?.label).toBe('PreToolUse denies process_refund ($500 > $300)');

    const s3 = executeDeclarativeSimulationStep({
      archetype: 'hook_lifecycle',
      currentMachine: s2,
      initialVariables: vars,
      args: { action: 'step', event: 'enforce_pretooluse_deny' },
      submissionId: 'sub_fmt_3',
      nowIso: '2026-12-25T00:00:02Z',
    }).machine;
    expect(s3.trace.at(-1)?.summary).toBe('PreToolUse blocked the $500 refund (> $300 cap).');
  });

  it('ConfigInspector runConfigValidationRpc surfaces error when custom onValidateConfig resolves to { ok: false, error }', async () => {
    const baseParams = {
      surfaceId: 'stage_cfg_err',
      validateArgs: { files: { f1: '{}' }, activeFileId: 'f1' },
      resolveSessionId: async () => 'sess_1',
    };

    await expect(
      runConfigValidationRpc({
        ...baseParams,
        onValidateConfig: async () => ({ ok: false, error: 'Custom validator rejected payload' }),
      })
    ).rejects.toThrow('Custom validator rejected payload');

    await expect(
      runConfigValidationRpc({
        ...baseParams,
        onValidateConfig: async () => ({ ok: false }),
      })
    ).rejects.toThrow('Config validation failed');

    // Void / null custom callbacks do not throw
    await expect(
      runConfigValidationRpc({
        ...baseParams,
        onValidateConfig: async () => undefined,
      })
    ).resolves.toBeNull();

    // Successful custom callback returns the payload
    const okRes = {
      ok: true as const,
      idempotentReplay: false,
      rpcMs: 2,
      revision: 2,
      result: { valid: true },
      surface: {
        surfaceId: 'stage_cfg_err',
        placement: 'stage' as const,
        widgetKind: 'config_inspector' as const,
        catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
        title: 'Config Lab',
        revision: 2,
        state: {},
        createSurfaceMessage: { version: '1.0', createSurface: { surfaceId: 'stage_cfg_err' } },
      },
    };
    await expect(
      runConfigValidationRpc({
        ...baseParams,
        onValidateConfig: async () => okRes,
      })
    ).resolves.toEqual(okRes);

    // Fallback fetch branch also rejects on { ok: false, error }
    await expect(
      runConfigValidationRpc({
        ...baseParams,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: false, error: 'RPC unavailable' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
      })
    ).rejects.toThrow('RPC unavailable');
  });
});
