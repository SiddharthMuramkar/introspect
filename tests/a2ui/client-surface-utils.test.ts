import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  applyDataA2uiToSurfaces,
  buildSurfaceProjections,
  extractClientSurfaceState,
  formatConflictValue,
  mergeCitations,
  sanitizeForA2uiDataModel,
  setAtJsonPointer,
  type DraftConflictState,
} from '@/lib/a2ui/client-surface-utils';
import { compileConceptCheckSurface, compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import type { CitationRecord, DataA2uiPayload, PersistedSurfaceDTO } from '@/lib/contracts';
import type { DebriefSummaryDTO } from '@/lib/debrief/types';

describe('client-surface-utils (dead-code-F10)', () => {
  it('merges citations deduplicated by index in ascending order', () => {
    const a: CitationRecord = {
      index: 2,
      chunkId: 'c2',
      docSlug: 'doc-2',
      sectionKey: 'doc-2#s',
      docTitle: 'Doc 2',
      headingPath: 'Doc 2',
      citationUrl: 'https://docs.anthropic.com/en/docs/2',
      scopeStatus: 'in_scope',
      excerpt: 'two',
      sourceStage: 'preload',
    };
    const b: CitationRecord = {
      ...a,
      index: 1,
      chunkId: 'c1',
      docTitle: 'Doc 1',
    };
    const bUpdated: CitationRecord = { ...b, docTitle: 'Doc 1 Updated' };
    const merged = mergeCitations([a, b], [bUpdated]);
    expect(merged.map((c) => [c.index, c.docTitle])).toEqual([
      [1, 'Doc 1 Updated'],
      [2, 'Doc 2'],
    ]);
  });

  it('sets nested JSON pointer values immutably and unescapes ~0 / ~1 tokens', () => {
    const base = { configInspector: { diagnostics: [], notes: 'keep' } };
    const next = setAtJsonPointer(base, '/configInspector/tutorAnnotation', 'Updated');
    expect(next).toEqual({
      configInspector: { diagnostics: [], notes: 'keep', tutorAnnotation: 'Updated' },
    });
    expect((base.configInspector as Record<string, unknown>).tutorAnnotation).toBeUndefined();

    const escaped = setAtJsonPointer({}, '/a~1b/c~0d', 42);
    expect(escaped).toEqual({ 'a/b': { 'c~d': 42 } });
  });

  it('applyDataA2uiToSurfaces preserves assetId, beatIndex, and beatId and ignores stale lower-revision updates', () => {
    const existing: PersistedSurfaceDTO = {
      surfaceId: 'stage_cfg_1',
      placement: 'stage',
      widgetKind: 'config_inspector',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: 'Config Lab',
      revision: 3,
      isActiveStageTab: true,
      displayOrder: 0,
      assetId: 'asset_d1_t3_l2_hooks_config',
      beatIndex: 1,
      beatId: 'beat_2',
      state: { notes: 'mine', tutorAnnotation: '' },
      createSurfaceMessage: {
        version: '1.0',
        createSurface: {
          surfaceId: 'stage_cfg_1',
          catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
          components: [{ id: 'root', component: 'ConfigInspector' }],
          dataModel: {
            configInspector: { notes: 'mine', tutorAnnotation: '' },
          },
        },
      },
    };

    const patchPayload: DataA2uiPayload = {
      surfaceId: 'stage_cfg_1',
      placement: 'stage',
      widgetKind: 'config_inspector',
      title: 'Config Lab',
      revision: 4,
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'stage_cfg_1',
            path: '/configInspector/tutorAnnotation',
            value: 'Check PreToolUse matcher.',
          },
        },
      ],
    };

    const updated = applyDataA2uiToSurfaces([existing], patchPayload);
    expect(updated).toHaveLength(1);
    expect(updated[0].revision).toBe(4);
    expect(updated[0].assetId).toBe('asset_d1_t3_l2_hooks_config');
    expect(updated[0].beatIndex).toBe(1);
    expect(updated[0].beatId).toBe('beat_2');
    expect(extractClientSurfaceState(updated[0])).toEqual({
      notes: 'mine',
      tutorAnnotation: 'Check PreToolUse matcher.',
    });

    // Stale lower-revision patch must NOT roll back rev 4 to rev 2
    const stalePayload: DataA2uiPayload = {
      ...patchPayload,
      revision: 2,
      messages: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'stage_cfg_1',
            path: '/configInspector/tutorAnnotation',
            value: 'STALE',
          },
        },
      ],
    };
    const afterStale = applyDataA2uiToSurfaces(updated, stalePayload);
    expect(afterStale[0].revision).toBe(4);
    expect(extractClientSurfaceState(afterStale[0]).tutorAnnotation).toBe('Check PreToolUse matcher.');
  });

  it('builds surface projections with dirty overlay, formats conflict values, and sanitizes A2UI `path` keys to `filePath`', () => {
    const surface: PersistedSurfaceDTO = {
      surfaceId: 'stage_cfg_1',
      placement: 'stage',
      widgetKind: 'config_inspector',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: 'Config Lab',
      revision: 2,
      state: { notes: 'base', draftFiles: { a: '1', b: '2' } },
      createSurfaceMessage: { version: '1.0', createSurface: { surfaceId: 'stage_cfg_1' } },
    };

    const projections = buildSurfaceProjections([surface], {
      stage_cfg_1: { draftFiles: { a: 'edited' } },
    });
    expect(projections).toEqual([
      {
        surfaceId: 'stage_cfg_1',
        widgetKind: 'config_inspector',
        placement: 'stage',
        revision: 2,
        summary: { draftFiles: { a: 'edited', b: '2' } },
      },
    ]);

    expect(formatConflictValue('')).toBe('(empty)');
    expect(formatConflictValue(null)).toBe('(empty)');
    expect(formatConflictValue('hello')).toBe('hello');
    expect(formatConflictValue({ x: 1 })).toBe('{"x":1}');
    expect(formatConflictValue('n'.repeat(160))).toBe('n'.repeat(160));
    expect(formatConflictValue('n'.repeat(161))).toBe(`${'n'.repeat(160)}…`);
    expect(formatConflictValue({ file: 'n'.repeat(500) })).toHaveLength(161);
    // Never cuts an emoji in half
    expect(formatConflictValue(`${'n'.repeat(159)}😀 tail`)).toBe(`${'n'.repeat(159)}…`);

    const conflict: DraftConflictState = {
      surfaceId: 'stage_cfg_1',
      currentRevision: 3,
      currentState: {},
      currentSurface: surface,
      localPatch: { notes: 'local' },
      conflicts: [],
    };
    expect(conflict.surfaceId).toBe('stage_cfg_1');

    const sanitized = sanitizeForA2uiDataModel({
      diagnostics: [{ path: '~/.claude.json', line: 3 }],
      nested: { path: '.mcp.json', filePath: 'explicit.json' },
    });
    expect(sanitized).toEqual({
      diagnostics: [{ filePath: '~/.claude.json', line: 3 }],
      nested: { filePath: 'explicit.json' },
    });
  });

  it('guards against __proto__, constructor, and prototype keys in setAtJsonPointer and sanitizeForA2uiDataModel', () => {
    const base = { safe: 'keep' };

    const viaProto = setAtJsonPointer(base, '/__proto__/polluted', true);
    const viaCtor = setAtJsonPointer(base, '/constructor/prototype/polluted', true);
    const viaPrototype = setAtJsonPointer(base, '/nested/prototype/polluted', true);
    const viaRoot = setAtJsonPointer(
      base,
      '/',
      JSON.parse('{"__proto__":{"polluted":true},"constructor":"bad","prototype":"bad","safe":"ok"}')
    );

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(viaProto)).toBe(Object.prototype);
    expect('polluted' in viaProto).toBe(false);
    expect(viaProto).toEqual({ safe: 'keep' });

    expect(Object.prototype.hasOwnProperty.call(viaCtor, 'constructor')).toBe(false);
    expect(viaCtor).toEqual({ safe: 'keep' });

    expect(Object.prototype.hasOwnProperty.call(viaPrototype, 'nested')).toBe(false);
    expect(viaPrototype).toEqual({ safe: 'keep' });

    expect(Object.getPrototypeOf(viaRoot)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(viaRoot, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(viaRoot, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(viaRoot, 'prototype')).toBe(false);
    expect(viaRoot).toEqual({ safe: 'ok' });

    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"prototype":{"y":2},"nested":{"__proto__":{"z":3},"path":"~/.claude.json"}}'
    ) as Record<string, unknown>;
    const sanitized = sanitizeForA2uiDataModel(malicious);

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(sanitized)).toBe(Object.prototype);
    expect('polluted' in sanitized).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, 'prototype')).toBe(false);
    const nested = sanitized.nested as Record<string, unknown>;
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
    expect('z' in nested).toBe(false);
    expect(nested).toEqual({ filePath: '~/.claude.json' });
  });
});

/**
 * Copied from `src/app/api/tutor/route.ts`, which does not export its schema. These values are
 * the contract: one projection that fails them rejects the learner's whole Tutor message.
 */
const TUTOR_ROUTE_MAX_BODY_BYTES = 65_536;
const TUTOR_ROUTE_MAX_MESSAGE_JSON_BYTES = 26_000;
const TUTOR_ROUTE_MAX_CONTEXT_BYTES = 8_192;
const utf8JsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const TutorRouteProjectionsSchema = z
  .array(
    z.object({
      surfaceId: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,79}$/),
      widgetKind: z.enum([
        'config_inspector',
        'architecture_diagram',
        'simulation_lab',
        'scenario_walkthrough',
        'concept_check',
        'debrief_summary',
      ]),
      placement: z.enum(['stage', 'inline']),
      revision: z.number().int().min(1),
      summary: z
        .record(z.string(), z.unknown())
        .refine((v) => utf8JsonBytes(v) <= TUTOR_ROUTE_MAX_CONTEXT_BYTES),
    })
  )
  .max(12);

function makeSurface(
  surfaceId: string,
  state: Record<string, unknown>,
  extra: Partial<PersistedSurfaceDTO> = {}
): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
    title: surfaceId,
    revision: 1,
    state,
    createSurfaceMessage: { version: '1.0', createSurface: { surfaceId } },
    ...extra,
  };
}

function makeMockExamDebriefSummary(): DebriefSummaryDTO {
  return {
    attemptId: 'attempt_mock_1',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    formTitle: 'Mock Exam 1',
    topicId: null,
    topicTitle: null,
    pinnedContentReleaseId: 'rel-1',
    status: 'submitted',
    submittedAt: '2026-07-01T10:00:00.000Z',
    gradedAt: '2026-07-01T10:00:00.000Z',
    overallScore: {
      accuracyPct: 50,
      correctCount: 30,
      totalItems: 60,
      missedCount: 30,
      unansweredCount: 0,
      flaggedCount: 0,
      elapsedSeconds: 5400,
      isPerfectScore: false,
    },
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    topicBreakdown: [],
    taskStatementBreakdown: [],
    itemChips: Array.from({ length: 60 }, (_, i) => ({
      itemPosition: i,
      questionNumber: i + 1,
      itemId: `mock-exam-1-q${i + 1}`,
      primaryTaskStatementId: '1.1',
      selectedDisplayLetter: 'A' as const,
      correctDisplayLetter: i % 2 === 0 ? ('A' as const) : ('B' as const),
      isCorrect: i % 2 === 0,
      isUnanswered: false,
      flagged: false,
      stemPreview: `Question ${i + 1} asks which hook should block an oversized refund…`,
      scenarioId: `scenario_${(i % 4) + 1}`,
      scenarioNumber: (i % 4) + 1,
    })),
    recommendedLessons: [],
    resultsUrl: '/attempts/attempt_mock_1/results',
    topicUrl: null,
    ungradedDrillsNote: 'Extra practice',
    serverBuiltNotice: 'Built from your submitted attempt.',
  };
}

describe('buildSurfaceProjections against the Tutor route limits', () => {
  it('keeps a 60-question Mock Exam Debrief sendable and still carries the unsaved Drill answer', () => {
    const summary = compileDebriefSummarySurface(makeMockExamDebriefSummary());
    // Guards the fixture: the summary alone is what broke the route limit.
    expect(utf8JsonBytes(summary.state)).toBeGreaterThan(TUTOR_ROUTE_MAX_CONTEXT_BYTES);
    const summarySurface = makeSurface(summary.surfaceId, summary.state, {
      placement: 'stage',
      widgetKind: 'debrief_summary',
      createSurfaceMessage: summary.createSurfaceMessage,
    });

    const drill = compileConceptCheckSurface({
      surfaceId: 'drill_1',
      checkId: 'drill_1',
      prompt: 'Which hook blocks the refund?',
      options: [
        { id: 'opt_a', label: 'PreToolUse' },
        { id: 'opt_b', label: 'PostToolUse' },
      ],
      correctOptionIds: ['opt_a'],
      examDomain: '1',
      taskStatement: '1.1',
      rationale: 'Block before the call.',
      citationIndices: [],
    });
    const drillSurface = makeSurface(drill.surfaceId, drill.state, {
      createSurfaceMessage: drill.createSurfaceMessage,
    });

    expect(buildSurfaceProjections([summarySurface, drillSurface], {})).toEqual([]);

    const projections = buildSurfaceProjections([summarySurface, drillSurface], {
      [drill.surfaceId]: { selectedOptionId: 'opt_b', selectedOptionIds: ['opt_b'] },
    });
    expect(TutorRouteProjectionsSchema.safeParse(projections).success).toBe(true);
    expect(projections).toEqual([
      {
        surfaceId: drill.surfaceId,
        widgetKind: 'concept_check',
        placement: 'inline',
        revision: 1,
        summary: { selectedOptionId: 'opt_b', selectedOptionIds: ['opt_b'] },
      },
    ]);
  });

  it('drops only an oversized projection, measured in UTF-8 bytes at the exact limit', () => {
    // {"notes":""} is 12 bytes, so 8,180 one-byte characters land exactly on 8,192.
    const atLimit = 'n'.repeat(8_180);
    // Fewer characters than the limit, more bytes: "é" is two bytes in UTF-8.
    const multiByte = 'é'.repeat(4_091);
    const surfaces = ['at_limit', 'one_over', 'multi_byte', 'small'].map((id) =>
      makeSurface(id, { notes: '' })
    );
    const projections = buildSurfaceProjections(surfaces, {
      at_limit: { notes: atLimit },
      one_over: { notes: `${atLimit}n` },
      multi_byte: { notes: multiByte },
      small: { notes: 'still here' },
    });
    expect(projections.map((p) => p.surfaceId)).toEqual(['at_limit', 'small']);
    expect(TutorRouteProjectionsSchema.safeParse(projections).success).toBe(true);
  });

  it('sends at most 12 and keeps the surfaces the Tutor prompt lists first', () => {
    const surfaces = Array.from({ length: 15 }, (_, i) =>
      makeSurface(`check_${i}`, { notes: '' }, { displayOrder: 14 - i })
    );
    surfaces.push(
      makeSurface('open_tab', { notes: '' }, { displayOrder: 99, isActiveStageTab: true })
    );
    const overlay = Object.fromEntries(surfaces.map((s) => [s.surfaceId, { notes: 'edit' }]));

    const projections = buildSurfaceProjections(surfaces, overlay);

    expect(TutorRouteProjectionsSchema.safeParse(projections).success).toBe(true);
    expect(projections.map((p) => p.surfaceId)).toEqual([
      'open_tab',
      ...Array.from({ length: 11 }, (_, i) => `check_${14 - i}`),
    ]);
  });

  it('leaves room in the 64 KB request body for the largest message and widget event', () => {
    const surfaces = Array.from({ length: 12 }, (_, i) => makeSurface(`check_${i}`, { notes: '' }));
    const projections = buildSurfaceProjections(
      surfaces,
      Object.fromEntries(surfaces.map((s) => [s.surfaceId, { notes: 'n'.repeat(8_000) }]))
    );
    const body = {
      sessionId: 's'.repeat(120),
      logicalTurnId: 'l'.repeat(120),
      retry: false,
      showAnotherWay: true,
      submissionId: 'b'.repeat(120),
      widgetEvent: {
        name: 'e'.repeat(120),
        surfaceId: 'f'.repeat(80),
        sourceComponentId: 'c'.repeat(80),
        submissionId: 'b'.repeat(120),
        context: { prompt: 'p'.repeat(TUTOR_ROUTE_MAX_CONTEXT_BYTES - 13) },
      },
      surfaceProjections: projections,
      messages: [
        {
          id: 'm'.repeat(120),
          role: 'user',
          parts: [{ type: 'text', text: 't'.repeat(TUTOR_ROUTE_MAX_MESSAGE_JSON_BYTES - 2) }],
        },
      ],
    };
    expect(projections.length).toBeGreaterThan(0);
    expect(utf8JsonBytes(body)).toBeLessThanOrEqual(TUTOR_ROUTE_MAX_BODY_BYTES);
  });

  it('skips surfaces whose overlay is empty or whose id the route would reject', () => {
    const surfaces = [
      makeSurface('empty_overlay', { notes: 'saved' }),
      makeSurface('inline_café', { notes: 'saved' }),
      makeSurface('ok', { notes: 'saved' }),
    ];
    const projections = buildSurfaceProjections(surfaces, {
      empty_overlay: {},
      inline_café: { notes: 'edit' },
      ok: { notes: 'edit' },
      not_on_screen: { notes: 'edit' },
    });
    expect(projections.map((p) => p.surfaceId)).toEqual(['ok']);
  });
});
