import { describe, expect, it } from 'vitest';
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
import type { CitationRecord, DataA2uiPayload, PersistedSurfaceDTO } from '@/lib/contracts';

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
        summary: { notes: 'base', draftFiles: { a: 'edited', b: '2' } },
      },
    ]);

    expect(formatConflictValue('')).toBe('(empty)');
    expect(formatConflictValue(null)).toBe('(empty)');
    expect(formatConflictValue('hello')).toBe('hello');
    expect(formatConflictValue({ x: 1 })).toBe('{"x":1}');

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
