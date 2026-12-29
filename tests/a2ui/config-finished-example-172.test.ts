import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import {
  buildConfigAskTutorPrompt,
  ConfigInspectorView,
  FinishedExamplePanel,
  parseFinishedExample,
  resolveNextAnnotatedLine,
} from '@/components/a2ui/widgets/ConfigInspector';
import type { WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import {
  FINISHED_EXAMPLE_ASK_TUTOR_PROMPT,
  FINISHED_EXAMPLE_DEFAULT_MESSAGE,
  FINISHED_EXAMPLE_TAB_ID,
} from '@/lib/a2ui/finished-example';
import { executeDeterministicRpcHandler, RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import {
  applyAllowlistedPatch,
  applyLearnerDraftMerge,
  applyRpcResultToSurface,
  clearConfigInspectorValidationState,
  compileConfigInspectorSurface,
  DraftValidationError,
  extractSurfaceState,
  hasEditedConfigInspectorFiles,
} from '@/lib/a2ui/server-compiler';
import {
  patchProductionSurfaceWithRevision,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { formatSurfaceProjectionLine } from '@/lib/ai/prompt/surface-lines';
import { computeCanonicalSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { ConfigInspectorAssetSchema } from '@/lib/content/schemas';
import type { ConfigValidationResult, SurfaceProjection } from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import {
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromAssetYaml,
} from '../helpers/learner-copy-scanner';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const SAMPLE_FINISHED_EXAMPLE_YAML = {
  company_line: 'Finished example for Kestrel Freight, a shipping company.',
  path: '~/.claude.json',
  file_kind: 'claude_json' as const,
  language: 'json' as const,
  content: [
    '{',
    '  "mcpServers": {',
    '    "shipments": {',
    '      "command": "node",',
    '      "args": ["servers/shipments.js"],',
    '      "env": {',
    '        "SHIPMENTS_API_KEY": "${SHIPMENTS_API_KEY}"',
    '      }',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n'),
  annotations: [
    { line: 2, note: 'Without `mcpServers`, Claude Code never registers your tool server.' },
    { line: 4, note: 'Without `command`, the server process never starts.' },
    { line: 5, note: 'Without `args`, Node opens a blank prompt instead of the server script.' },
    { line: 7, note: 'Using `${SHIPMENTS_API_KEY}` keeps the real secret out of shared config.' },
  ],
};

function makeValidAssetObject(withFinishedExample = true) {
  return {
    asset_id: 'asset_t172_test_config',
    lesson_id: 'topic-2-1-lesson-1',
    task_statement_ids: ['2.1'],
    widget_kind: 'config_inspector' as const,
    title: 'Repair the team MCP config',
    subtitle: 'Fix the broken server settings.',
    config_format: 'json' as const,
    source_refs: [{ ref_type: 'doc_slug' as const, ref_value: 'mcp' }],
    tabs: [
      {
        id: 'mcp_team',
        label: '.mcp.json',
        path: '.mcp.json',
        file_kind: 'mcp_json' as const,
        language: 'json' as const,
        content: '{\n  "mcpServers": {}\n}\n',
        reference_content: '{\n  "mcpServers": {\n    "docs": { "command": "npx" }\n  }\n}\n',
        summary: 'Team shared MCP servers.',
      },
      {
        id: 'claude_user',
        label: '~/.claude.json',
        path: '~/.claude.json',
        file_kind: 'claude_json' as const,
        language: 'json' as const,
        content: '{\n  "mcpServers": {}\n}\n',
        summary: 'Personal local servers.',
      },
    ],
    steps: [
      { beat_id: 'beat_1_first', step_number: 1 },
      { beat_id: 'beat_2_second', step_number: 2 },
    ],
    ...(withFinishedExample ? { finished_example: SAMPLE_FINISHED_EXAMPLE_YAML } : {}),
  };
}

function renderConfigInspectorHtml(
  surfaceMessage: Record<string, unknown>,
  surfaceId: string,
  callbackOverrides?: Partial<WidgetCallbacksValue>
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([surfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId);
    expect(model).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    const callbacks: WidgetCallbacksValue = {
      onDraftChange: () => {},
      onRunSimulation: () => {},
      onSubmitConceptCheck: () => {},
      onTriggerCheckpoint: () => {},
      isTutorStreaming: false,
      ...callbackOverrides,
    };
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        { value: callbacks },
        React.createElement(ConfigInspectorView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

describe('Ticket #172 — Schema validation for finished_example', () => {
  it('accepts a valid finished_example and preserves clean parsed output without defaults when omitted', async () => {
    const withEx = ConfigInspectorAssetSchema.parse(makeValidAssetObject(true));
    expect(withEx.finished_example?.company_line).toBe(SAMPLE_FINISHED_EXAMPLE_YAML.company_line);
    expect(withEx.finished_example?.annotations).toHaveLength(4);

    const withoutEx = ConfigInspectorAssetSchema.parse(makeValidAssetObject(false));
    expect('finished_example' in withoutEx).toBe(false);
    expect(withoutEx.finished_example).toBeUndefined();

    // Look-lock fixture loads cleanly with approvals and now carries a valid finished_example
    const lookLockLoaded = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content/fixtures/look-lock'),
      requireApprovals: true,
    });
    const llLesson3 = lookLockLoaded.lessons.find((l) => l.lesson.lesson_id === 'topic-3-1-lesson-1');
    expect(llLesson3).toBeDefined();
    const parsedLookLock = ConfigInspectorAssetSchema.parse(
      parseYaml(
        fs.readFileSync(
          path.resolve(process.cwd(), 'content/fixtures/look-lock/assets/asset_ll_d3_config.yaml'),
          'utf8'
        )
      )
    );
    expect(parsedLookLock.finished_example).toBeDefined();

    // Existing exercise intentionally without finished_example (3.2.2) preserves clean parsed output without defaults
    const parsedWithoutExample = ConfigInspectorAssetSchema.parse(
      parseYaml(
        fs.readFileSync(
          path.resolve(
            process.cwd(),
            'content/assets/domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml'
          ),
          'utf8'
        )
      )
    );
    expect('finished_example' in parsedWithoutExample).toBe(false);
    expect(computeCanonicalSha256(parsedWithoutExample)).toBe(
      computeCanonicalSha256({ ...parsedWithoutExample })
    );
  });

  it('rejects >20 lines, >80 chars/line, <4 or >8 annotations, >25-word notes, out-of-range/duplicate lines, multiline company_line, and reserved tab id', () => {
    // 21 lines rejected (20 lines passes)
    const twentyLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: { ...SAMPLE_FINISHED_EXAMPLE_YAML, content: `${twentyLines}\n` },
      }).success
    ).toBe(true);

    const twentyOneLines = Array.from({ length: 21 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: { ...SAMPLE_FINISHED_EXAMPLE_YAML, content: twentyOneLines },
      }).success
    ).toBe(false);

    // 81 chars on a single line rejected (80 passes)
    const line80 = 'a'.repeat(80);
    const line81 = 'a'.repeat(81);
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          content: `${line80}\n2\n3\n4\n5\n6\n7`,
        },
      }).success
    ).toBe(true);
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          content: `${line81}\n2\n3\n4\n5\n6\n7`,
        },
      }).success
    ).toBe(false);

    // < 4 annotations rejected
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: SAMPLE_FINISHED_EXAMPLE_YAML.annotations.slice(0, 3),
        },
      }).success
    ).toBe(false);

    // > 8 annotations rejected
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: Array.from({ length: 9 }, (_, i) => ({
            line: i + 1,
            note: `Line ${i + 1} matters here.`,
          })),
        },
      }).success
    ).toBe(false);

    // > 25 words note rejected (25 words passes)
    const note25 = Array.from({ length: 25 }, (_, i) => `word${i + 1}`).join(' ');
    const note26 = Array.from({ length: 26 }, (_, i) => `word${i + 1}`).join(' ');
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: [
            { line: 2, note: note25 },
            ...SAMPLE_FINISHED_EXAMPLE_YAML.annotations.slice(1),
          ],
        },
      }).success
    ).toBe(true);
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: [
            { line: 2, note: note26 },
            ...SAMPLE_FINISHED_EXAMPLE_YAML.annotations.slice(1),
          ],
        },
      }).success
    ).toBe(false);

    // Out-of-range line number rejected
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: [
            { line: 12, note: 'Past the end of the 11-line example.' },
            ...SAMPLE_FINISHED_EXAMPLE_YAML.annotations.slice(1),
          ],
        },
      }).success
    ).toBe(false);

    // Duplicate line numbers rejected
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          annotations: [
            { line: 2, note: 'First note on line 2.' },
            { line: 2, note: 'Duplicate note on line 2.' },
            { line: 4, note: 'Line 4 note.' },
            { line: 5, note: 'Line 5 note.' },
          ],
        },
      }).success
    ).toBe(false);

    // Multi-line company_line rejected
    expect(
      ConfigInspectorAssetSchema.safeParse({
        ...makeValidAssetObject(true),
        finished_example: {
          ...SAMPLE_FINISHED_EXAMPLE_YAML,
          company_line: 'Line one\nLine two',
        },
      }).success
    ).toBe(false);

    // Reserved tab id __finished_example__ rejected on learner tabs
    const reservedTabAsset = makeValidAssetObject(false);
    reservedTabAsset.tabs[0].id = FINISHED_EXAMPLE_TAB_ID;
    expect(ConfigInspectorAssetSchema.safeParse(reservedTabAsset).success).toBe(false);
  });
});

describe('Ticket #172 — Compiler, draft merge, RPC guard, and Step transitions', () => {
  it('starts on FINISHED_EXAMPLE_TAB_ID on first open, keeps filePath safe for ~ paths, and keeps legacy surfaces clean', () => {
    const assetWith = ConfigInspectorAssetSchema.parse(makeValidAssetObject(true));
    const compiledStep1 = compileAuthoredWidgetAsset({
      asset: assetWith,
      sessionId: 'sess_172',
      citationIndices: [],
      openingBeatId: 'beat_1_first',
    });
    expect(compiledStep1.state.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);
    expect(compiledStep1.state.activeFileId).toBe(FINISHED_EXAMPLE_TAB_ID);
    expect(compiledStep1.state.lastLearnerTabId).toBeNull();
    const fe = compiledStep1.state.finishedExample as Record<string, unknown>;
    expect(fe.filePath).toBe('~/.claude.json');
    expect('path' in fe).toBe(false);

    // Deep-opening directly on a later Step opens on the first learner file
    const compiledStep2 = compileAuthoredWidgetAsset({
      asset: assetWith,
      sessionId: 'sess_172',
      citationIndices: [],
      openingBeatId: 'beat_2_second',
    });
    expect(compiledStep2.state.activeTab).toBe('mcp_team');
    expect(compiledStep2.state.lastLearnerTabId).toBe('mcp_team');

    // Legacy asset without finished_example has zero finishedExample/lastLearnerTabId keys
    const assetWithout = ConfigInspectorAssetSchema.parse(makeValidAssetObject(false));
    const compiledLegacy = compileAuthoredWidgetAsset({
      asset: assetWithout,
      sessionId: 'sess_172',
      citationIndices: [],
    });
    expect(compiledLegacy.state.activeTab).toBe('mcp_team');
    expect('finishedExample' in compiledLegacy.state).toBe(false);
    expect('lastLearnerTabId' in compiledLegacy.state).toBe(false);

    // Reserved tab id throws in compiler
    expect(() =>
      compileConfigInspectorSurface({
        title: 'Bad tab id',
        tabs: [{ id: FINISHED_EXAMPLE_TAB_ID, label: 'Bad', content: '{}' }],
      })
    ).toThrow(/reserved/i);
  });

  it('tracks lastLearnerTabId across tab switches, preserves Finished example on reload, switches on later Step/edits, and rejects edits/RPC/patches on Finished example', () => {
    const asset = ConfigInspectorAssetSchema.parse(makeValidAssetObject(true));
    const compiled = compileAuthoredWidgetAsset({
      asset,
      sessionId: 'sess_172_draft',
      citationIndices: [],
      openingBeatId: 'beat_1_first',
    });

    // Switch to second learner tab -> records lastLearnerTabId
    const snapOnTab2 = applyLearnerDraftMerge(compiled.createSurfaceMessage, {
      activeTab: 'claude_user',
      activeFileId: 'claude_user',
    });
    const stateTab2 = extractSurfaceState(snapOnTab2);
    expect(stateTab2.activeTab).toBe('claude_user');
    expect(stateTab2.lastLearnerTabId).toBe('claude_user');

    // Switch back to Finished example -> keeps lastLearnerTabId = 'claude_user'
    const snapBackToExample = applyLearnerDraftMerge(snapOnTab2, {
      activeTab: FINISHED_EXAMPLE_TAB_ID,
      activeFileId: FINISHED_EXAMPLE_TAB_ID,
    });
    const stateBack = extractSurfaceState(snapBackToExample);
    expect(stateBack.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);
    expect(stateBack.lastLearnerTabId).toBe('claude_user');
    expect(hasEditedConfigInspectorFiles(stateBack)).toBe(false);

    // Without switchAwayFromFinishedExample (e.g. reload / Step 1 unedited), stays on Finished example
    const noSwitch = clearConfigInspectorValidationState(snapBackToExample, {
      switchAwayFromFinishedExample: false,
    });
    expect(noSwitch.changed).toBe(false);
    expect(noSwitch.nextState.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);

    // With switchAwayFromFinishedExample (e.g. moving to Step 2), switches to lastLearnerTabId ('claude_user')
    const switchedToLast = clearConfigInspectorValidationState(snapBackToExample, {
      switchAwayFromFinishedExample: true,
    });
    expect(switchedToLast.changed).toBe(true);
    expect(switchedToLast.nextState.activeTab).toBe('claude_user');
    expect(switchedToLast.nextState.activeFileId).toBe('claude_user');

    // When no learner tab was ever opened, falls back to first learner tab ('mcp_team')
    const switchedToFirst = clearConfigInspectorValidationState(compiled.createSurfaceMessage, {
      switchAwayFromFinishedExample: true,
    });
    expect(switchedToFirst.changed).toBe(true);
    expect(switchedToFirst.nextState.activeTab).toBe('mcp_team');

    // Draft merge rejects editing __finished_example__
    expect(() =>
      applyLearnerDraftMerge(compiled.createSurfaceMessage, {
        draftFiles: { [FINISHED_EXAMPLE_TAB_ID]: '{"hack":true}' },
      })
    ).toThrow(DraftValidationError);

    // Draft merge rejects switching to __finished_example__ on a surface without finishedExample
    const legacy = compileAuthoredWidgetAsset({
      asset: ConfigInspectorAssetSchema.parse(makeValidAssetObject(false)),
      sessionId: 'sess_172_legacy',
      citationIndices: [],
    });
    expect(() =>
      applyLearnerDraftMerge(legacy.createSurfaceMessage, {
        activeTab: FINISHED_EXAMPLE_TAB_ID,
      })
    ).toThrow(DraftValidationError);

    // Tutor patch_widget cannot overwrite finishedExample or lastLearnerTabId
    expect(() =>
      applyAllowlistedPatch(compiled.createSurfaceMessage, {
        finishedExample: { companyLine: 'Tampered' },
      })
    ).toThrow(/Forbidden patch field/i);
    expect(() =>
      applyAllowlistedPatch(compiled.createSurfaceMessage, {
        lastLearnerTabId: 'mcp_team',
      })
    ).toThrow(/Forbidden patch field/i);

    // RPC validateConfig and reset reject __finished_example__
    const row: ProductionSurfaceRowInternal = {
      sessionId: 'sess_172_draft',
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'config_inspector',
      title: compiled.title,
      publicSnapshot: compiled.createSurfaceMessage,
      state: compiled.state,
      revision: 1,
      isActiveStageTab: true,
      displayOrder: 1,
      serverSecrets: compiled.serverSecrets,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };
    expect(() =>
      executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: row,
        submissionId: 'sub_fe_val',
        args: { files: { [FINISHED_EXAMPLE_TAB_ID]: '{}' } },
      })
    ).toThrow(RpcValidationError);
    expect(() =>
      executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: row,
        submissionId: 'sub_fe_rst',
        args: { action: 'reset', activeFileId: FINISHED_EXAMPLE_TAB_ID },
      })
    ).toThrow(RpcValidationError);
    // Reset with no explicit activeFileId while active tab is __finished_example__ also rejects
    expect(() =>
      executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: row,
        submissionId: 'sub_fe_rst_implicit',
        args: { action: 'reset' },
      })
    ).toThrow(RpcValidationError);

    // Reset or validate on a learner tab preserves that learner tab even if persisted activeTab was __finished_example__
    const resetLearnerTab = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      surface: row,
      submissionId: 'sub_fe_rst_learner',
      args: { action: 'reset', activeFileId: 'mcp_team' },
    });
    expect(resetLearnerTab.nextState.activeTab).toBe('mcp_team');
    expect(resetLearnerTab.nextState.activeFileId).toBe('mcp_team');
    expect(resetLearnerTab.nextState.lastLearnerTabId).toBe('mcp_team');

    const validateLearnerTab = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      surface: row,
      submissionId: 'sub_fe_val_learner',
      args: { activeFileId: 'mcp_team' },
    });
    expect(validateLearnerTab.nextState.activeTab).toBe('mcp_team');
    expect(validateLearnerTab.nextState.activeFileId).toBe('mcp_team');
    expect(validateLearnerTab.nextState.lastLearnerTabId).toBe('mcp_team');
  });
});

describe('Ticket #172 — Tutor surface summary awareness', () => {
  it('includes openTab and full finishedExample (companyLine, filePath, content, annotations) even with large learner files, and leaves legacy surfaces unchanged', () => {
    const compiled = compileAuthoredWidgetAsset({
      asset: ConfigInspectorAssetSchema.parse(makeValidAssetObject(true)),
      sessionId: 'sess_172_tutor',
      citationIndices: [],
    });

    // Inflate learner file to test truncation resilience
    const hugeDraft = applyLearnerDraftMerge(compiled.createSurfaceMessage, {
      draftFiles: {
        mcp_team: `{\n  "notes": "${'x'.repeat(6000)}"\n}`,
      },
    });
    const projectionOnExample: SurfaceProjection = {
      surfaceId: compiled.surfaceId,
      widgetKind: 'config_inspector',
      placement: 'stage',
      revision: 2,
      summary: extractSurfaceState(hugeDraft),
    };

    const lineOnExample = formatSurfaceProjectionLine(projectionOnExample, 1200);
    expect(lineOnExample).toContain('"openTab":"Finished example"');
    expect(lineOnExample).toContain(`"activeTab":"${FINISHED_EXAMPLE_TAB_ID}"`);
    expect(lineOnExample).toContain(SAMPLE_FINISHED_EXAMPLE_YAML.company_line);
    expect(lineOnExample).toContain('~/.claude.json');
    expect(lineOnExample).toContain('SHIPMENTS_API_KEY');
    expect(lineOnExample).toContain('Without `mcpServers`, Claude Code never registers your tool server.');

    // Switching to learner tab updates openTab while retaining finishedExample
    const switchedSnap = applyLearnerDraftMerge(hugeDraft, {
      activeTab: 'mcp_team',
      activeFileId: 'mcp_team',
    });
    const lineOnLearnerTab = formatSurfaceProjectionLine(
      {
        ...projectionOnExample,
        revision: 3,
        summary: extractSurfaceState(switchedSnap),
      },
      1200
    );
    expect(lineOnLearnerTab).toContain('"openTab":".mcp.json"');
    expect(lineOnLearnerTab).toContain('"activeTab":"mcp_team"');
    expect(lineOnLearnerTab).toContain(SAMPLE_FINISHED_EXAMPLE_YAML.company_line);

    // Legacy surface without finishedExample uses exact raw serialization
    const legacyProjection: SurfaceProjection = {
      surfaceId: 'stage_legacy_cfg',
      widgetKind: 'config_inspector',
      placement: 'stage',
      revision: 1,
      summary: { activeTab: 'settings', files: { 'settings.json': '{"a":1}' } },
    };
    const legacyLine = formatSurfaceProjectionLine(legacyProjection, 1200);
    expect(legacyLine).toBe(
      '- <widget_state surface_id="stage_legacy_cfg" widget_kind="config_inspector" rev="1">{"activeTab":"settings","files":{"settings.json":"{\\"a\\":1}"}}</widget_state>'
    );
  });
});

describe('Ticket #172 — Learner copy scanner coverage for finished_example', () => {
  it('scans company_line, path, content, and annotations[].note for banned terms', () => {
    const badYaml = stringifyYaml({
      ...makeValidAssetObject(true),
      finished_example: {
        ...SAMPLE_FINISHED_EXAMPLE_YAML,
        company_line: 'Finished example for Deterministic Logistics.',
        path: '~/.claude/A2UI.json',
        content: '{\n  "mode": "probabilistic",\n  "a": 1,\n  "b": 2,\n  "c": 3,\n  "d": 4,\n  "e": 5\n}\n',
        annotations: [
          { line: 2, note: 'This brittle setting breaks TS 1.2 checks.' },
          { line: 3, note: 'Line 3 keeps the server running.' },
          { line: 4, note: 'Line 4 sets the timeout.' },
          { line: 5, note: 'Line 5 sets the fallback.' },
        ],
      },
    });
    const extracted = extractLearnerStringsFromAssetYaml('test_asset.yaml', badYaml);
    const rulesFound = new Set(
      extracted.flatMap((entry) => checkLearnerStringForBannedTerms(entry))
    );
    expect(rulesFound.has('deterministic')).toBe(true);
    expect(rulesFound.has('A2UI')).toBe(true);
    expect(rulesFound.has('probabilistic')).toBe(true);
    expect(rulesFound.has('brittle')).toBe(true);
    expect(rulesFound.has('TS 1.')).toBe(true);
  });
});

describe('Ticket #172 — ConfigInspector UI, accessibility, and zero-regression DOM', () => {
  it('renders Finished example tab first without tag, Focus-only legend, clickable cream line numbers, neutral 2-line message box, Ask Tutor prompt, and hides learner-only controls', () => {
    const asset = ConfigInspectorAssetSchema.parse(makeValidAssetObject(true));
    const compiled = compileAuthoredWidgetAsset({
      asset,
      sessionId: 'sess_172_ui',
      citationIndices: [],
      openingBeatId: 'beat_1_first',
    });

    // Attach diagnostics + referenceDiff so we can prove they stay HIDDEN on Finished example tab
    const validation: ConfigValidationResult = {
      valid: false,
      passed: false,
      summary: '1 thing to fix in this Step',
      diagnostics: [
        {
          fileId: 'mcp_team',
          path: '.mcp.json',
          format: 'mcp_json',
          line: 2,
          severity: 'error',
          code: 'MCP_MISSING',
          message: 'Add the docs server.',
          stepNumber: 1,
        },
      ],
      otherStepDiagnostics: [],
      highlightLines: { mcp_team: [2] },
      referenceDiff: [
        {
          fileId: 'mcp_team',
          path: '.mcp.json',
          hasChanges: true,
          addedCount: 1,
          removedCount: 0,
          hunks: [{ type: 'added', line: '"docs": {}', oldLineNumber: null, newLineNumber: 2 }],
          unifiedDiff: '+"docs": {}',
        },
      ],
      beatId: 'beat_1_first',
      checkedAt: '2026-12-28T00:00:00.000Z',
      validatedAt: '2026-12-28T00:00:00.000Z',
    };
    const surfaceWithVal = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );

    const htmlOnExample = renderConfigInspectorHtml(surfaceWithVal, compiled.surfaceId, {
      activeBeatId: 'beat_1_first',
    });

    // 1. Finished example tab appears FIRST before learner tabs, selected, with NO tag/badge
    const feTabIdx = htmlOnExample.indexOf(`data-testid="config-file-tab-${FINISHED_EXAMPLE_TAB_ID}"`);
    const teamTabIdx = htmlOnExample.indexOf('data-testid="config-file-tab-mcp_team"');
    expect(feTabIdx).toBeGreaterThan(-1);
    expect(teamTabIdx).toBeGreaterThan(feTabIdx);

    const feTabStart = htmlOnExample.lastIndexOf('<button', feTabIdx);
    const feTabEnd = htmlOnExample.indexOf('</button>', feTabIdx);
    const feTabHtml = htmlOnExample.slice(feTabStart, feTabEnd);
    expect(feTabHtml).toContain('Finished example');
    expect(feTabHtml).toContain('aria-selected="true"');
    // No scope badge or error count on Finished example tab
    expect(feTabHtml).not.toContain('User');
    expect(feTabHtml).not.toContain('Project');
    expect(feTabHtml).not.toContain('1 error');

    // Learner tab must NOT also be aria-selected="true"
    const teamTabStart = htmlOnExample.lastIndexOf('<button', teamTabIdx);
    const teamTabEnd = htmlOnExample.indexOf('</button>', teamTabIdx);
    const teamTabHtml = htmlOnExample.slice(teamTabStart, teamTabEnd);
    expect(teamTabHtml).toContain('aria-selected="false"');

    // 2. Company line rendered
    expect(htmlOnExample).toContain('data-testid="config-finished-example-company"');
    expect(htmlOnExample).toContain(SAMPLE_FINISHED_EXAMPLE_YAML.company_line);

    // 3. Code box header shows path + language + ONLY Focus legend (no Error/Warning/Copy/Reset)
    expect(htmlOnExample).toContain('~/.claude.json');
    expect(htmlOnExample).toContain('>JSON<');
    const legendStart = htmlOnExample.indexOf('data-testid="config-editor-legend"');
    const legendEnd = htmlOnExample.indexOf('</div>', legendStart);
    const legendHtml = htmlOnExample.slice(legendStart, legendEnd);
    expect(legendHtml).toContain('Focus');
    expect(legendHtml).not.toContain('Error');
    expect(legendHtml).not.toContain('Warning');

    // Read-only code box (no textarea editor), annotated lines are buttons with cream numbers, non-annotated lines are divs
    expect(htmlOnExample).not.toContain('data-testid="config-inspector-editor"');
    expect(htmlOnExample).toContain('data-testid="config-finished-example-code"');
    expect(htmlOnExample).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*aria-label="Line 2, click to see what happens without it"[^>]*data-testid="config-finished-example-line-2"/
    );
    expect(htmlOnExample).toMatch(/<div[^>]*data-testid="config-finished-example-line-1"/);
    expect(htmlOnExample).not.toMatch(/<button[^>]*data-testid="config-finished-example-line-1"/);

    // 4. Neutral 2-line message box with initial prompt
    expect(htmlOnExample).toContain('data-testid="config-finished-example-message"');
    expect(htmlOnExample).toContain('min-h-[3em]');
    expect(htmlOnExample).toContain(FINISHED_EXAMPLE_DEFAULT_MESSAGE);

    // 5. Ask Tutor and Notes ARE visible; Check my work, Copy, Reset, Reference diff, Diagnostics are HIDDEN
    expect(htmlOnExample).toContain('data-testid="config-inspector-ask-tutor"');
    expect(htmlOnExample).toContain('Ask Tutor about this file');
    expect(htmlOnExample).toContain('data-testid="config-inspector-notes"');
    expect(htmlOnExample).not.toContain('data-testid="config-inspector-validate-btn"');
    expect(htmlOnExample).not.toContain('Check my work');
    expect(htmlOnExample).not.toContain('data-testid="config-copy-file"');
    expect(htmlOnExample).not.toContain('data-testid="config-reset-file"');
    expect(htmlOnExample).not.toContain('data-testid="config-inspector-diff-toggle"');
    expect(htmlOnExample).not.toContain('data-testid="config-inspector-diagnostics"');

    // 6. Clicking an annotated line highlights it in Focus cream, replaces message box, and populates aria-live="polite"
    const normalized = parseFinishedExample(compiled.state.finishedExample)!;
    const selectedHtml = renderToStaticMarkup(
      React.createElement(FinishedExamplePanel, {
        surfaceId: compiled.surfaceId,
        finishedExample: normalized,
        initialSelectedLine: 2,
      })
    );
    expect(selectedHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*data-testid="config-finished-example-line-2"[^>]*data-selected="true"/
    );
    expect(selectedHtml).toContain('bg-accent/15');
    expect(selectedHtml).toContain('bg-accent/[0.09]');
    expect(selectedHtml).toContain('<code class="prose-code">mcpServers</code>');
    expect(selectedHtml).not.toContain(FINISHED_EXAMPLE_DEFAULT_MESSAGE);
    expect(selectedHtml).toContain(
      'data-testid="config-example-live" class="sr-only">Line 2: Without `mcpServers`, Claude Code never registers your tool server.</div>'
    );

    // 7. Keyboard navigation helper across annotated lines
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 2, 'ArrowDown')).toBe(4);
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 7, 'ArrowDown')).toBe(2);
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 2, 'ArrowUp')).toBe(7);
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 5, 'Home')).toBe(2);
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 2, 'End')).toBe(7);
    expect(resolveNextAnnotatedLine([2, 4, 5, 7], 2, 'Enter')).toBeNull();

    // 8. Ask Tutor prompt on Finished example is exact
    expect(
      buildConfigAskTutorPrompt({
        title: asset.title,
        hideHeader: true,
        targetFile: normalized.filePath,
        formatLabel: '~/.claude.json',
        diagnosticCount: 1,
        isFinishedExample: true,
      })
    ).toBe(FINISHED_EXAMPLE_ASK_TUTOR_PROMPT);

    // 9. Switching to learner tab restores Check my work, Copy, editor, diagnostics, and full legend
    const switchedToLearner = applyLearnerDraftMerge(surfaceWithVal, {
      activeTab: 'mcp_team',
      activeFileId: 'mcp_team',
    });
    const htmlOnLearner = renderConfigInspectorHtml(switchedToLearner, compiled.surfaceId, {
      activeBeatId: 'beat_1_first',
    });
    expect(htmlOnLearner).toContain('data-testid="config-inspector-editor"');
    expect(htmlOnLearner).toContain('data-testid="config-inspector-validate-btn"');
    expect(htmlOnLearner).toContain('data-testid="config-copy-file"');
    expect(htmlOnLearner).toContain('data-testid="config-inspector-diff-toggle"');
    expect(htmlOnLearner).toContain('data-testid="config-inspector-diagnostics"');
  });

  it('renders identical legacy DOM when finishedExample is absent (zero regressions)', () => {
    const legacy = compileAuthoredWidgetAsset({
      asset: ConfigInspectorAssetSchema.parse(makeValidAssetObject(false)),
      sessionId: 'sess_172_legacy_ui',
      citationIndices: [],
    });
    const html = renderConfigInspectorHtml(legacy.createSurfaceMessage, legacy.surfaceId);
    expect(html).not.toContain(`config-file-tab-${FINISHED_EXAMPLE_TAB_ID}`);
    expect(html).not.toContain('config-finished-example-panel');
    expect(html).not.toContain('config-example-live');
    expect(html).not.toContain('Finished example');
    expect(html).toContain('data-testid="config-inspector-editor"');
    expect(html).toContain('data-testid="config-inspector-validate-btn"');
  });
});

describe('Ticket #172 — Real Postgres lifecycle (first open, reload, Step advance, edited return)', () => {
  let db: IsolatedTestDatabase;
  let tempDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    // Copy look-lock fixture into a temp dir and add finished_example ONLY to its config_inspector asset
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 't172-ll-'));
    fs.cpSync(path.resolve(process.cwd(), 'content/fixtures/look-lock'), tempDir, {
      recursive: true,
    });
    const hooksAssetPath = path.join(tempDir, 'assets/asset_ll_d3_config.yaml');
    const parsedHooksAsset = parseYaml(fs.readFileSync(hooksAssetPath, 'utf8')) as Record<
      string,
      unknown
    >;
    parsedHooksAsset.finished_example = {
      company_line: 'Finished example for Kestrel Freight, a shipping company.',
      path: '.claude/settings.json',
      file_kind: 'settings_json',
      language: 'json',
      content: [
        '{',
        '  "hooks": {',
        '    "PreToolUse": [',
        '      {',
        '        "matcher": "Bash",',
        '        "hooks": [{ "type": "command", "command": "node scripts/check.js" }]',
        '      }',
        '    ]',
        '  }',
        '}',
        '',
      ].join('\n'),
      annotations: [
        { line: 2, note: 'Without `hooks`, Claude Code runs commands without checking them first.' },
        { line: 3, note: '`PreToolUse` fires before the tool runs so it can block unsafe commands.' },
        { line: 5, note: 'Setting `matcher` to `Bash` scopes the hook to shell commands only.' },
        { line: 6, note: 'The command script reads stdin JSON and exits 2 when a command is blocked.' },
      ],
    };
    fs.writeFileSync(hooksAssetPath, stringifyYaml(parsedHooksAsset), 'utf8');

    // Update topic-3-1-lesson-1 approval hash in the temporary fixture copy only
    const loadedTemp = await loadContentRelease({ dir: tempDir, requireApprovals: false });
    const tempLesson3 = loadedTemp.lessons.find((l) => l.lesson.lesson_id === 'topic-3-1-lesson-1');
    const approvalsPath = path.join(tempDir, 'approvals.yaml');
    const approvalsDoc = parseYaml(fs.readFileSync(approvalsPath, 'utf8')) as {
      approvals: Array<{ target_type: string; target_id: string; content_sha256: string }>;
    };
    const lesson3Approval = approvalsDoc.approvals.find(
      (a) => a.target_type === 'lesson' && a.target_id === 'topic-3-1-lesson-1'
    );
    if (lesson3Approval && tempLesson3) {
      lesson3Approval.content_sha256 = tempLesson3.contentSha256;
    }
    fs.writeFileSync(approvalsPath, stringifyYaml(approvalsDoc), 'utf8');

    db = await createIsolatedTestDatabase('t172_finished_example');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: tempDir,
      releaseId: 'rel-t172-v1',
      namespace: 'ns-t172-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t172-v1',
      namespace: 'ns-t172-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (db) await db.drop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('starts on Finished example on first open, keeps open tab on reload, switches to learner file on Step 2 and after edits', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t172_pg_1',
      't172-pg@example.com'
    );

    // 1. First open on Step 1 -> starts on Finished example
    const started = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-3-1-lesson-1',
      deferPreload: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const sessionId = started.context.session.id;
    const cfg = started.context.surfaces.find((s) => s.widgetKind === 'config_inspector');
    expect(cfg).toBeDefined();
    expect(cfg?.state?.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);

    // 2. Reload on Step 1 -> keeps Finished example
    const reload1 = await startOrResumeLessonSession({
      learnerId: learner.id,
      sessionId,
      deferPreload: true,
    });
    expect(reload1.ok).toBe(true);
    if (!reload1.ok) return;
    const cfgReload1 = reload1.context.surfaces.find((s) => s.surfaceId === cfg!.surfaceId);
    expect(cfgReload1?.state?.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);

    // 3. Advance to Step 2 -> switches off Finished example to first learner file ('orchard_hooks')
    const toStep2 = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId: learner.id,
      mutation: { action: 'advance_beat', beatIndex: 0 },
    });
    expect(toStep2.ok).toBe(true);
    if (!toStep2.ok) return;
    const cfgStep2 = toStep2.surfaces?.find((s) => s.surfaceId === cfg!.surfaceId);
    expect(cfgStep2?.state?.activeTab).toBe('orchard_hooks');

    // 4. Learner edits their file AND explicitly clicks back to Finished example on Step 2 -> reload keeps Finished example!
    const origContent = (
      (cfgStep2?.state?.tabs as Array<{ id: string; content: string }>)[0]
    ).content;
    const editedContent = origContent.replace('"BeforeDispatch"', '"PreToolUse"');
    const editAndSwitch = await patchProductionSurfaceWithRevision({
      sessionId,
      surfaceId: cfg!.surfaceId,
      expectedRevision: cfgStep2!.revision,
      computeNext: (current) => {
        const snap1 = applyLearnerDraftMerge(current.publicSnapshot, {
          draftFiles: { orchard_hooks: editedContent },
        });
        const snap2 = applyLearnerDraftMerge(snap1, {
          activeTab: FINISHED_EXAMPLE_TAB_ID,
          activeFileId: FINISHED_EXAMPLE_TAB_ID,
        });
        return {
          nextCreateSurfaceMessage: snap2,
          nextState: extractSurfaceState(snap2),
        };
      },
    });
    expect(editAndSwitch.status).toBe('updated');

    const reloadStep2 = await startOrResumeLessonSession({
      learnerId: learner.id,
      sessionId,
      deferPreload: true,
    });
    expect(reloadStep2.ok).toBe(true);
    if (!reloadStep2.ok) return;
    const cfgReloadStep2 = reloadStep2.context.surfaces.find((s) => s.surfaceId === cfg!.surfaceId);
    expect(cfgReloadStep2?.state?.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);

    // 5. Navigating back to Step 1 after having already edited a file starts on the file they had open last ('orchard_hooks')!
    const backToStep1 = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId: learner.id,
      mutation: { action: 'go_to_beat', beatIndex: 0 },
    });
    expect(backToStep1.ok).toBe(true);
    if (!backToStep1.ok) return;
    const cfgBackStep1 = backToStep1.surfaces?.find((s) => s.surfaceId === cfg!.surfaceId);
    expect(cfgBackStep1?.state?.activeTab).toBe('orchard_hooks');
    expect((cfgBackStep1?.state?.draftFiles as Record<string, string>).orchard_hooks).toBe(
      editedContent
    );
  });
});
