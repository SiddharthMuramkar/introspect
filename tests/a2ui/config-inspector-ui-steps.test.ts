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
import { describe, expect, it, vi } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import {
  ConfigInspectorView,
  getLineStartOffset,
  runConfigValidationRpc,
} from '@/components/a2ui/widgets/ConfigInspector';
import type { WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import {
  applyRpcResultToSurface,
  compileConfigInspectorSurface,
} from '@/lib/a2ui/server-compiler';
import type { ConfigValidationResult } from '@/lib/contracts';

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

function makeTwoTabSurface() {
  return compileConfigInspectorSurface({
    surfaceId: 'cfg_ui_steps',
    title: 'Multi-Step Config',
    tabs: [
      {
        id: 'claude_md',
        label: 'CLAUDE.md',
        path: 'CLAUDE.md',
        fileKind: 'claude_md',
        content: '# Guide\n\n@docs/missing.md\n\nKeep secrets out.\n',
      },
      {
        id: 'hooks',
        label: '.claude/settings.json',
        path: '.claude/settings.json',
        fileKind: 'settings_json',
        content: '{\n  "hooks": {\n    "PreToolUse": []\n  }\n}\n',
      },
    ],
  });
}

describe('getLineStartOffset', () => {
  it('computes exact 0-based start offset for every line including empty lines and CRLF', () => {
    const sample = 'first\nsecond\n\nfourth';
    expect(getLineStartOffset(sample, 1)).toBe(0);
    expect(getLineStartOffset(sample, 2)).toBe(6);
    expect(getLineStartOffset(sample, 3)).toBe(13);
    expect(getLineStartOffset(sample, 4)).toBe(14);
    expect(getLineStartOffset(sample, 99)).toBe(sample.length);
    expect(getLineStartOffset(sample, 0)).toBe(0);

    const crlf = 'alpha\r\nbeta\r\ngamma';
    expect(getLineStartOffset(crlf, 2)).toBe(7);
    expect(getLineStartOffset(crlf, 3)).toBe(13);
    expect(crlf.slice(getLineStartOffset(crlf, 2), getLineStartOffset(crlf, 2) + 4)).toBe('beta');
    expect(crlf.slice(getLineStartOffset(crlf, 3))).toBe('gamma');
  });
});

describe('ConfigInspectorView Step-scoped result box, other-Steps disclosure, and Check again state', () => {
  it('renders Step done in green with closed disclosure line for other Steps, zero tags/colours/highlights for other-Step items', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: true,
      passed: true,
      summary: 'Step 3 done. 2 things are left for Step 4.',
      diagnostics: [],
      otherStepDiagnostics: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          line: 3,
          severity: 'error',
          code: 'CLAUDE_MD_BROKEN_IMPORT',
          message: 'Import target docs/missing.md does not exist.',
          stepNumber: 4,
        },
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 3,
          severity: 'warning',
          code: 'HOOKS_EMPTY',
          message: 'PreToolUse hook list is empty.',
          stepNumber: 4,
        },
      ],
      highlightLines: {},
      referenceDiff: [],
      beatId: 'beat_3',
      stepNumber: 3,
      otherStepNumbers: [4],
      checkedFiles: {
        claude_md: '# Guide\n\n@docs/missing.md\n\nKeep secrets out.\n',
        hooks: '{\n  "hooks": {\n    "PreToolUse": []\n  }\n}\n',
      },
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );

    const html = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_3',
    });

    // Exactly one result box, green heading, exact text
    expect((html.match(/data-testid="config-inspector-diagnostics"/g) ?? []).length).toBe(1);
    expect(html).toContain('bg-ok/[0.06]');
    expect(html).toContain('font-medium text-ok');
    expect(html).toContain('Step 3 done. 2 things are left for Step 4.');

    // File tabs & header right counts count ONLY this Step's problems (zero error/warning badges)
    expect(html).not.toContain('1 error');
    expect(html).not.toContain('1 warning');
    expect(html).not.toContain('2 errors');

    // Screen reader live region holds the new heading
    expect(html).toMatch(
      /data-testid="config-validation-live"[^>]*>Step 3 done\. 2 things are left for Step 4\.</
    );

    // Closed disclosure line at the bottom of the box styled like Mock exams' "Scores by exam area"
    expect(html).toContain('data-testid="config-other-steps-details"');
    expect(html).not.toMatch(/<details[^>]*data-testid="config-other-steps-details"[^>]*\bopen\b/);
    expect(html).toContain('2 things left for Step 4');
    expect(html).toContain('CLAUDE.md');
    expect(html).toContain('Line 3');
    expect(html).toContain('Import target docs/missing.md does not exist.');

    // Other-Step items have NO severity tag, NO severity colour, and NO editor line highlight!
    const detailsSection = html.slice(html.indexOf('data-testid="config-other-steps-details"'));
    expect(detailsSection).not.toContain('>Error<');
    expect(detailsSection).not.toContain('>Warning<');
    expect(detailsSection).not.toContain('text-bad');
    expect(detailsSection).not.toContain('text-warn');
    expect(detailsSection).not.toContain('border-l-bad');
    expect(detailsSection).not.toContain('border-l-warn');
    expect(html).not.toContain('data-highlighted="true"');
  });

  it('formats multiple other Steps cleanly ("3 things left for Steps 2 and 4") and counts only this Step on tabs and header', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: false,
      passed: false,
      summary: '1 thing to fix in this Step',
      diagnostics: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          line: 3,
          severity: 'error',
          code: 'CLAUDE_MD_BROKEN_IMPORT',
          message: 'Fix broken import.',
          stepNumber: 3,
        },
      ],
      otherStepDiagnostics: [
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 2,
          severity: 'error',
          code: 'OTHER_STEP_2',
          message: 'Earlier step task.',
          stepNumber: 2,
        },
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 3,
          severity: 'error',
          code: 'OTHER_STEP_4A',
          message: 'Later step task A.',
          stepNumber: 4,
        },
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 4,
          severity: 'warning',
          code: 'OTHER_STEP_4B',
          message: 'Later step task B.',
          stepNumber: 4,
        },
      ],
      highlightLines: { claude_md: [3] },
      referenceDiff: [],
      beatId: 'beat_3',
      stepNumber: 3,
      otherStepNumbers: [2, 4],
      checkedFiles: {
        claude_md: '# Guide\n\n@docs/missing.md\n\nKeep secrets out.\n',
        hooks: '{\n  "hooks": {\n    "PreToolUse": []\n  }\n}\n',
      },
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );

    const html = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_3',
    });

    // Red header for this Step's 1 error
    expect(html).toContain('bg-bad/[0.06]');
    expect(html).toContain('1 thing to fix in this Step');
    expect(html).toContain('1 error');
    expect(html).not.toContain('3 errors');
    expect(html).not.toContain('1 warning');

    // Tab badge for hooks must NOT show other-Step counts!
    const hooksTabStart = html.indexOf('data-testid="config-file-tab-hooks"');
    const hooksTabEnd = html.indexOf('</button>', hooksTabStart);
    const hooksTabHtml = html.slice(hooksTabStart, hooksTabEnd);
    expect(hooksTabHtml).not.toContain('error');
    expect(hooksTabHtml).not.toContain('warning');

    // Line 3 is highlighted in CLAUDE.md
    expect(html).toContain('data-line="3" data-highlighted="true" data-severity="error"');

    // Disclosure summary names both Steps 2 and 4
    expect(html).toContain('3 things left for Steps 2 and 4');
  });

  it('shows "Check again" in note grey with no icon, no tint, no line marks, while keeping list and counts when stale or edited', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: false,
      passed: false,
      summary: '1 thing to fix in this Step',
      diagnostics: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          line: 3,
          severity: 'error',
          code: 'CLAUDE_MD_BROKEN_IMPORT',
          message: 'Fix broken import.',
          stepNumber: 1,
        },
      ],
      otherStepDiagnostics: [
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 3,
          severity: 'warning',
          code: 'OTHER_STEP_2',
          message: 'Later task.',
          stepNumber: 2,
        },
      ],
      highlightLines: { claude_md: [3] },
      referenceDiff: [],
      beatId: 'beat_1',
      stepNumber: 1,
      otherStepNumbers: [2],
      checkedFiles: {
        claude_md: '# Guide\n\n@docs/missing.md\n\nKeep secrets out.\n',
        hooks: '{\n  "hooks": {\n    "PreToolUse": []\n  }\n}\n',
      },
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );

    // Simulate learner edit in dirtyDraftOverlay (before server PATCH completes)
    const htmlFromOverlay = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_1',
      dirtyDraftOverlay: {
        [compiled.surfaceId]: {
          draftFiles: {
            claude_md: '# Guide\n\n@docs/fixed.md\n\nKeep secrets out.\n',
          },
        },
      },
    });

    // Also simulate persisted validationStale: true after reload
    const persistedStale = structuredClone(nextMsg);
    const dm = (persistedStale.createSurface as Record<string, unknown>).dataModel as {
      configInspector: Record<string, unknown>;
    };
    dm.configInspector.validationStale = true;
    dm.configInspector.highlightLines = {};
    const htmlFromPersisted = renderConfigInspectorHtml(persistedStale, compiled.surfaceId, {
      activeBeatId: 'beat_1',
    });

    for (const html of [htmlFromOverlay, htmlFromPersisted]) {
      // Box stays present
      expect(html).toContain('data-testid="config-inspector-diagnostics"');
      // Heading is "Check again" in note grey (text-ink-faint)
      expect(html).toMatch(
        /data-testid="config-validation-summary"[^>]*class="[^"]*\btext-ink-faint\b[^"]*"[^>]*>Check again</
      );
      // Header bar has NO background tint and NO icon SVG
      const diagStart = html.indexOf('data-testid="config-inspector-diagnostics"');
      const ulStart = html.indexOf('<ul', diagStart);
      const headerHtml = html.slice(diagStart, ulStart);
      expect(headerHtml).not.toContain('bg-bad/[0.06]');
      expect(headerHtml).not.toContain('bg-warn/[0.06]');
      expect(headerHtml).not.toContain('bg-ok/[0.06]');
      expect(headerHtml).not.toContain('<svg');
      // Counts at right & list & other-Steps disclosure STAY
      expect(headerHtml).toContain('1 error');
      expect(html).toContain('Fix broken import.');
      expect(html).toContain('1 thing left for Step 2');
      // Editor line marks in gutter & backdrop are GONE!
      const editorHtml = html.slice(0, diagStart);
      expect(editorHtml).not.toContain('data-highlighted="true"');
      expect(editorHtml).not.toContain('data-severity="error"');
      expect(editorHtml).not.toContain('bg-bad/[0.11]');
      expect(editorHtml).not.toContain('bg-bad/25');
      // Live region does NOT announce Check again as a check result
      expect(html).not.toMatch(/data-testid="config-validation-live"[^>]*>Check again</);
    }
  });

  it('hides stale Step validation results when activeBeatId changes to another Step', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: false,
      passed: false,
      summary: '1 thing to fix in this Step',
      diagnostics: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          line: 3,
          severity: 'error',
          code: 'CLAUDE_MD_BROKEN_IMPORT',
          message: 'Fix broken import.',
          stepNumber: 1,
        },
      ],
      otherStepDiagnostics: [],
      highlightLines: { claude_md: [3] },
      referenceDiff: [],
      beatId: 'beat_1',
      stepNumber: 1,
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );

    const htmlOnStep2 = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_2',
    });
    expect(htmlOnStep2).not.toContain('data-testid="config-inspector-diagnostics"');
    expect(htmlOnStep2).not.toContain('data-highlighted="true"');
    expect(htmlOnStep2).not.toContain('1 thing to fix in this Step');
  });

  it('forwards reset action through runConfigValidationRpc', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        result: { reset: true, activeFileId: 'claude_md', draftFiles: { claude_md: '# Clean' } },
      }),
    }));

    const res = await runConfigValidationRpc({
      surfaceId: 'cfg_ui_steps',
      validateArgs: {
        action: 'reset',
        files: { claude_md: '# Clean' },
        activeFileId: 'claude_md',
      },
      resolveSessionId: async () => 'sess_1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res?.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown[])[1] ? ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body : '{}'));
    expect(body.fn).toBe('validateConfig');
    expect(body.args.action).toBe('reset');
  });

  it('renders yellow "1 line to compare" without "Step N done", using warning tag/counts/marks and announcing heading to screen readers (#144)', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: true,
      passed: false,
      summary: '1 line to compare',
      diagnostics: [
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 3,
          severity: 'warning',
          code: 'CONFIG_LINE_TO_COMPARE',
          message: "We can't judge this line. Compare it in Reference diff.",
        },
      ],
      otherStepDiagnostics: [],
      highlightLines: { hooks: [3] },
      referenceDiff: [],
      beatId: 'beat_3',
      stepNumber: 3,
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );
    // Select the hooks tab so gutter highlights on line 3 are visible
    const dm = (nextMsg.createSurface as Record<string, unknown>).dataModel as {
      configInspector: Record<string, unknown>;
    };
    dm.configInspector.activeTab = 'hooks';
    dm.configInspector.activeFile = 'hooks';
    dm.configInspector.activeFileId = 'hooks';

    const html = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_3',
    });

    // Yellow heading without "Step 3 done"
    expect(html).toContain('bg-warn/[0.06]');
    expect(html).not.toContain('bg-ok/[0.06]');
    expect(html).not.toContain('bg-bad/[0.06]');
    expect(html).toContain('font-medium text-warn');
    expect(html).toContain('1 line to compare');
    expect(html).not.toContain('Step 3 done');

    // Warning tag, warning counts on header & file tab, and yellow gutter/backdrop highlight
    expect(html).toContain('1 warning');
    expect(html).toContain('>Warning<');
    expect(html).toContain("We can&#x27;t judge this line. Compare it in Reference diff.");
    expect(html).toContain('data-line="3" data-highlighted="true" data-severity="warning"');
    expect(html).toContain('bg-warn/25 text-warn font-semibold');

    // Screen reader live region announces the heading
    expect(html).toMatch(/data-testid="config-validation-live"[^>]*>1 line to compare</);
  });

  it('renders compare line below things to fix when both exist, with heading counting only things to fix (#144)', () => {
    const compiled = makeTwoTabSurface();
    const validation: ConfigValidationResult = {
      valid: false,
      passed: false,
      summary: '1 thing to fix in this Step',
      diagnostics: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          line: 3,
          severity: 'error',
          code: 'CONFIG_RULE_VALUE_ABSENT',
          message: 'Remove the broken import.',
        },
        {
          fileId: 'hooks',
          path: '.claude/settings.json',
          format: 'settings_json',
          line: 3,
          severity: 'warning',
          code: 'CONFIG_LINE_TO_COMPARE',
          message: "We can't judge this line. Compare it in Reference diff.",
        },
      ],
      otherStepDiagnostics: [],
      highlightLines: { claude_md: [3], hooks: [3] },
      referenceDiff: [],
      beatId: 'beat_3',
      stepNumber: 3,
      checkedAt: '2026-01-01T00:00:00.000Z',
      validatedAt: '2026-01-01T00:00:00.000Z',
    };
    const nextMsg = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'config_inspector',
      validation
    );
    const html = renderConfigInspectorHtml(nextMsg, compiled.surfaceId, {
      activeBeatId: 'beat_3',
    });

    expect(html).toContain('1 thing to fix in this Step');
    expect(html).toContain('1 error');
    expect(html).toContain('1 warning');
    const errorIdx = html.indexOf('Remove the broken import.');
    const compareIdx = html.indexOf("We can&#x27;t judge this line. Compare it in Reference diff.");
    expect(errorIdx).toBeGreaterThan(-1);
    expect(compareIdx).toBeGreaterThan(errorIdx);
  });
});
