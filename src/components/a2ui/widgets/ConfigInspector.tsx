'use client';

import { useEffect, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
} from './shared';

const LANGUAGE_NAMES: Record<string, string> = {
  json: 'JSON',
  markdown: 'Markdown',
  yaml: 'YAML',
  typescript: 'TypeScript',
  python: 'Python',
};

export function ConfigInspectorView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'config_inspector_surface';
  const statePath = resolveStatePath(props.statePath, '/configInspector');

  const cfgState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Hook Configuration Inspector');
  const subtitle = resolveTextProp(context, props.subtitle, '');
  const configFormat = typeof props.configFormat === 'string' ? props.configFormat : 'json';

  const [copied, setCopied] = useState(false);

  const tabs = Array.isArray(cfgState?.tabs)
    ? cfgState.tabs.filter(
        (t): t is Record<string, unknown> =>
          isRecord(t) && typeof t.id === 'string' && typeof t.content === 'string',
      )
    : [];

  const overlayActiveTab = callbacks.dirtyDraftOverlay?.[surfaceId]?.activeTab;
  const initialTabId =
    typeof overlayActiveTab === 'string'
      ? overlayActiveTab
      : typeof cfgState?.activeTab === 'string'
        ? cfgState.activeTab
        : tabs[0]
          ? String(tabs[0].id)
          : '';
  const [selectedTabId, setSelectedTabId] = useState<string>(initialTabId);

  useEffect(() => {
    if (initialTabId && !tabs.some((t) => String(t.id) === selectedTabId)) {
      setSelectedTabId(initialTabId);
    }
  }, [initialTabId, selectedTabId, tabs]);

  const activeTab = tabs.find((t) => String(t.id) === selectedTabId) ?? tabs[0] ?? null;
  const language =
    activeTab && typeof activeTab.language === 'string' ? activeTab.language : configFormat;
  const summary = activeTab && typeof activeTab.summary === 'string' ? activeTab.summary : null;

  const rawCode = activeTab
    ? activeTab.content
    : (cfgState?.code ?? cfgState?.content ?? cfgState?.config ?? cfgState?.spec);
  const code =
    typeof rawCode === 'string'
      ? rawCode
      : rawCode === undefined || rawCode === null
        ? ''
        : JSON.stringify(rawCode, null, 2);

  const annotations = Array.isArray(cfgState?.annotations)
    ? cfgState.annotations
    : Array.isArray(cfgState?.highlights)
      ? cfgState.highlights
      : Array.isArray(cfgState?.sections)
        ? cfgState.sections
        : [];

  const filePath =
    typeof cfgState?.filePath === 'string'
      ? cfgState.filePath
      : typeof cfgState?.filename === 'string'
        ? cfgState.filename
        : null;
  const codeName = filePath ?? LANGUAGE_NAMES[language] ?? language;

  const handleSelectTab = (tabId: string) => {
    setSelectedTabId(tabId);
    context.dataContext.dataModel.set(`${statePath}/activeTab`, tabId);
    callbacks.onDraftChange(surfaceId, { activeTab: tabId });
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  const handleWalkthrough = () => {
    callbacks.onTriggerCheckpoint({
      name: 'inspect_config_checkpoint',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('cfg_chk'),
      context: { title, filePath },
    });
  };

  return (
    <div className="space-y-6">
      <div className="max-w-[68ch] break-words">
        <h3 className="text-lead leading-snug font-medium">{title}</h3>
        {subtitle && (
          <p className="mt-1 text-ui text-ink-muted">
            <InlineText text={subtitle} />
          </p>
        )}
      </div>

      <TutorNote state={cfgState} />

      <div>
        {tabs.length > 1 && (
          <div
            role="group"
            aria-label={title}
            className="mb-4 flex gap-6 overflow-x-auto border-b border-line"
          >
            {tabs.map((tab) => {
              const id = String(tab.id);
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activeTab !== null && String(activeTab.id) === id}
                  onClick={() => handleSelectTab(id)}
                  className="tab -outline-offset-2"
                >
                  {typeof tab.label === 'string' ? tab.label : id}
                </button>
              );
            })}
          </div>
        )}

        {summary && (
          <p className="mb-3 max-w-[68ch] text-ui break-words text-ink-muted">
            <InlineText text={summary} />
          </p>
        )}

        {code ? (
          <>
            <div className="mb-1 flex items-center justify-between gap-4">
              <p className="min-w-0 truncate text-note text-ink-faint">{codeName}</p>
              <button type="button" onClick={handleCopy} className="btn-quiet shrink-0">
                <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre
              role="group"
              aria-label={`${codeName} code`}
              tabIndex={0}
              className="code-block max-h-[30rem] overflow-y-auto"
            >
              <code>{code}</code>
            </pre>
          </>
        ) : (
          <p className="text-ui text-ink-muted">
            There’s no configuration here yet. Ask the tutor to show you one.
          </p>
        )}
      </div>

      {annotations.length > 0 && (
        <dl className="max-w-[68ch] space-y-3 text-ui break-words">
          {annotations.map((item, idx) => {
            const obj: Record<string, unknown> = isRecord(item) ? item : { note: String(item) };
            const heading = String(obj.label ?? obj.title ?? obj.path ?? `Note ${idx + 1}`);
            const body = String(obj.description ?? obj.note ?? '');
            return (
              <div key={idx}>
                <dt className="font-medium">
                  <InlineText text={heading} />
                </dt>
                {body && (
                  <dd className="mt-0.5 text-ink-muted">
                    <InlineText text={body} />
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      )}

      <button
        type="button"
        disabled={callbacks.isTutorStreaming}
        onClick={handleWalkthrough}
        className="btn-secondary"
      >
        Walk me through this
      </button>

      <Sources indices={cfgState?.citations} />
    </div>
  );
}
