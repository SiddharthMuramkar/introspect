import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';

const hoisted = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerRefresh: vi.fn(),
  latestWidgetCallbacks: null as {
    onDraftChange: (surfaceId: string, patch: Record<string, unknown>) => void;
    onSubmitConceptCheck: (
      surfaceId: string,
      selected: string | string[],
      submissionId?: string
    ) => void | Promise<void>;
    exam?: string | null;
  } | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/lessons/topic-1-1-lesson-1',
  useRouter: () => ({
    push: hoisted.routerPush,
    replace: vi.fn(),
    refresh: hoisted.routerRefresh,
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

vi.mock('@/components/a2ui/DynamicA2uiSurface', async () => {
  const ReactMod = await import('react');
  const { WidgetCallbacksContext } = await import('@/components/a2ui/ccaf-catalog-react');
  return {
    DynamicA2uiSurface: ({
      surface,
    }: {
      surface: { surfaceId: string; title: string };
    }) => {
      const callbacks = ReactMod.useContext(WidgetCallbacksContext);
      if (callbacks) {
        hoisted.latestWidgetCallbacks = {
          onDraftChange: callbacks.onDraftChange,
          onSubmitConceptCheck: callbacks.onSubmitConceptCheck,
          exam: callbacks.exam,
        };
      }
      return ReactMod.createElement('div', { 'data-mock-surface': surface.surfaceId }, surface.title);
    },
  };
});

import {
  getCcafReactCatalog,
  WidgetCallbacksContext,
} from '@/components/a2ui/ccaf-catalog-react';
import {
  ConfigInspectorView,
  runConfigValidationRpc,
} from '@/components/a2ui/widgets/ConfigInspector';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
import {
  resolveWidgetExamParam,
  type WidgetCallbacksValue,
} from '@/components/a2ui/widgets/shared';
import {
  ProductionLessonWorkspace,
  fetchLessonSessionOnce,
} from '@/components/lesson/ProductionLessonWorkspace';
import {
  requestLessonSession,
  requestLinkedStep,
} from '@/components/lesson/lesson-workspace-logic';
import { flushSurfaceDraftKeepalive } from '@/lib/a2ui/draft-sync';
import {
  compileConfigInspectorSurface,
  compileScenarioWalkthroughSurface,
} from '@/lib/a2ui/server-compiler';
import type { PersistedSurfaceDTO } from '@/lib/contracts';

// ---------------------------------------------------------------------------
// Minimal React 19 DOM harness (matches tests/recall/recall-ui.test.tsx)
// ---------------------------------------------------------------------------

type MiniListener = {
  listener: (ev: MiniEvent) => void;
  capture: boolean;
};

class MiniEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;
  key = '';
  shiftKey = false;
  isComposing = false;
  keyCode = 0;
  detail = 1;
  private stopped = false;

  constructor(
    type: string,
    init?: {
      bubbles?: boolean;
      cancelable?: boolean;
      key?: string;
      shiftKey?: boolean;
    }
  ) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    this.cancelable = Boolean(init?.cancelable);
    this.key = init?.key ?? '';
    this.shiftKey = Boolean(init?.shiftKey);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
  stopImmediatePropagation() {
    this.stopped = true;
  }
  get isStopped() {
    return this.stopped;
  }
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;
  private listeners = new Map<string, MiniListener[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  addEventListener(type: string, listener: (ev: MiniEvent) => void, options?: boolean | AddEventListenerOptions) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.listener === listener && item.capture === capture)) {
      list.push({ listener, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(type: string, listener: (ev: MiniEvent) => void, options?: boolean | AddEventListenerOptions) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.listener === listener && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this;
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    if (this.ownerDocument && path[path.length - 1] !== this.ownerDocument) {
      path.push(this.ownerDocument);
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i];
      ev.currentTarget = node;
      for (const entry of [...(node.listeners.get(ev.type) ?? [])]) {
        if (entry.capture) entry.listener.call(node, ev);
      }
      if (ev.isStopped) break;
    }
    if (!ev.isStopped) {
      for (let i = 0; i < path.length; i += 1) {
        const node = path[i];
        if (i > 0 && !ev.bubbles) break;
        ev.currentTarget = node;
        for (const entry of [...(node.listeners.get(ev.type) ?? [])]) {
          if (!entry.capture) entry.listener.call(node, ev);
        }
        if (ev.isStopped) break;
      }
    }
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      this.appendChild(new MiniText(val, this.ownerDocument));
    }
  }
}

class MiniText extends MiniNode {
  nodeValue: string;
  constructor(text: string, ownerDocument: MiniDocument | null) {
    super(3, '#text', ownerDocument);
    this.nodeValue = text;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(val: string) {
    this.nodeValue = val;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  private _value = '';
  disabled = false;
  checked = false;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  dataset: Record<string, string> = {};
  classList = {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false,
  };

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
  }
  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v ?? '');
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(val: string) {
    this.attrs.set('class', val);
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(val: string) {
    this.attrs.set('id', val);
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    if (name === 'disabled') this.disabled = true;
    if (name === 'value') this._value = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === 'disabled') this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  scrollTo() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
  }
  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  matches(selector: string): boolean {
    const tag = selector.toUpperCase();
    return this.tagName === tag;
  }
  findAll(predicate: (el: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (predicate(child)) out.push(child);
        child.findAll(predicate, out);
      }
    }
    return out;
  }
  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute('data-testid') === testId)[0] ?? null;
  }
  findById(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute('id') === id)[0] ?? null;
  }
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement | null = null;
  visibilityState: 'visible' | 'hidden' = 'visible';
  defaultView: unknown = null;
  oninput: unknown = null;
  onchange: unknown = null;
  onsubmit: unknown = null;
  onclick: unknown = null;
  onkeydown: unknown = null;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement('html', this);
    this.body = new MiniElement('body', this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tagName: string): MiniElement {
    return new MiniElement(tagName, this);
  }
  createElementNS(_ns: string, tagName: string): MiniElement {
    return new MiniElement(tagName, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniText {
    return new MiniText(text, this);
  }
  getElementById(id: string): MiniElement | null {
    return this.body.findById(id);
  }
  querySelector(): MiniElement | null {
    return null;
  }
  querySelectorAll(): MiniElement[] {
    return [];
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

function installMiniDom(locationPath = '/lessons/topic-1-1-lesson-1', locationSearch = '?exam=demo-f') {
  const doc = new MiniDocument();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const winListeners = new Map<string, Set<(ev: MiniEvent) => void>>();
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const location = {
    pathname: locationPath,
    search: locationSearch,
    hash: '',
    href: `http://localhost:3000${locationPath}${locationSearch}`,
    assign: vi.fn(),
    replace: vi.fn(),
  };
  const history = {
    replaceState: vi.fn((_state: unknown, _title: string, url?: string | URL | null) => {
      if (typeof url === 'string') {
        const parsed = new URL(url, 'http://localhost:3000');
        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;
        location.href = parsed.href;
      }
    }),
    pushState: vi.fn(),
  };
  const win = {
    document: doc,
    location,
    history,
    localStorage,
    sessionStorage,
    navigator: { userAgent: 'vitest' },
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({
      matches: true,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
    scrollTo: () => {},
    addEventListener: (type: string, fn: (ev: MiniEvent) => void) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: MiniEvent) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (ev: MiniEvent) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return !ev.defaultPrevented;
    },
    getSelection: () => ({
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
    }),
    Event: MiniEvent,
    CustomEvent: MiniEvent,
    HTMLElement: MiniElement,
    HTMLTextAreaElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: class HTMLIFrameElement {},
    ShadowRoot: class ShadowRoot {},
    Element: MiniElement,
    Node: MiniNode,
  };
  doc.defaultView = win;

  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('sessionStorage', sessionStorage);
  vi.stubGlobal('HTMLElement', MiniElement);
  vi.stubGlobal('HTMLTextAreaElement', MiniElement);
  vi.stubGlobal('HTMLInputElement', MiniElement);
  vi.stubGlobal('HTMLIFrameElement', win.HTMLIFrameElement);
  vi.stubGlobal('ShadowRoot', win.ShadowRoot);
  vi.stubGlobal('Element', MiniElement);
  vi.stubGlobal('Node', MiniNode);
  vi.stubGlobal('Event', MiniEvent);
  vi.stubGlobal('requestAnimationFrame', win.requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', win.cancelAnimationFrame);
  vi.stubGlobal('matchMedia', win.matchMedia);
  vi.stubGlobal('CSS', { supports: () => false });
  (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
    container,
    cleanup() {
      (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
      vi.unstubAllGlobals();
    },
  };
}

function makeComponentContextFromMessage(
  surfaceId: string,
  createSurfaceMessage: Record<string, unknown>
): { context: ComponentContext; dispose: () => void } {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
  const surface = processor.getSurface(surfaceId);
  if (!surface) throw new Error(`Missing surface ${surfaceId}`);
  return {
    context: new ComponentContext(surface, 'root'),
    dispose: () => processor.dispose(),
  };
}

describe('Ticket #220 — Client API exam forwarding across Lesson workspace, keepalive flush, and widgets', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    hoisted.latestWidgetCallbacks = null;
  });

  it('forwards exam on GET/POST /api/lesson/session, scopes fetchLessonSessionOnce dedup key by exam, and forwards exam on requestLinkedStep & flushSurfaceDraftKeepalive', async () => {
    const fetchUrls: Array<{ url: string; method: string; body: Record<string, unknown> | null; keepalive?: boolean }> = [];
    const resolvers: Array<() => void> = [];

    const fetchMock = vi.fn().mockImplementation((input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      fetchUrls.push({ url, method, body, keepalive: init?.keepalive });

      if (url.startsWith('/api/lesson/session')) {
        return new Promise<Response>((resolve) => {
          resolvers.push(() =>
            resolve(
              new Response(JSON.stringify({ ok: true, url }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })
            )
          );
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Concurrent fetchLessonSessionOnce for SAME lessonId across DIFFERENT exams must NOT dedup
    const pDemoA = fetchLessonSessionOnce('topic-1-1-lesson-1', false, { exam: 'demo-f' });
    const pDemoB = fetchLessonSessionOnce('topic-1-1-lesson-1', false, { exam: 'demo-f' });
    const pAf = fetchLessonSessionOnce('topic-1-1-lesson-1', false, { exam: 'ccar-f' });
    expect(pDemoA).toBe(pDemoB);
    expect(pDemoA).not.toBe(pAf);
    expect(fetchUrls.filter((c) => c.url.startsWith('/api/lesson/session'))).toHaveLength(2);
    expect(fetchUrls[0].url).toBe('/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f');
    expect(fetchUrls[1].url).toBe('/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=ccar-f');
    for (const r of resolvers) r();
    await Promise.all([pDemoA, pDemoB, pAf]);

    // 2. Guest POST /api/lesson/session includes exam query param
    resolvers.length = 0;
    const guestPostPromise = requestLessonSession('demof-l1', 'POST', { exam: 'demo-f' });
    expect(fetchUrls.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/lesson/session?lessonId=demof-l1&exam=demo-f',
    });
    resolvers.forEach((r) => r());
    await guestPostPromise;

    // 3. Linked-step move POST /api/lesson/progress includes exam in JSON body
    const linkedOutcome = await requestLinkedStep('ts_demo_1', 2, 10, {
      fromQuestions: true,
      exam: 'demo-f',
    });
    expect(linkedOutcome.kind).toBe('moved');
    expect(fetchUrls.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/lesson/progress',
      body: {
        sessionId: 'ts_demo_1',
        action: 'go_to_beat',
        beatIndex: 2,
        fromQuestions: true,
        exam: 'demo-f',
      },
    });

    // 4. Keepalive PATCH /api/a2ui/surfaces/[surfaceId]/state includes exam in JSON body
    await flushSurfaceDraftKeepalive({
      sessionId: 'ts_demo_1',
      surfaceId: 'stage_cfg_1',
      expectedRevision: 2,
      patch: { files: { 'a.json': '{}' } },
      exam: 'demo-f',
    });
    expect(fetchUrls.at(-1)).toMatchObject({
      method: 'PATCH',
      url: '/api/a2ui/surfaces/stage_cfg_1/state',
      keepalive: true,
      body: {
        sessionId: 'ts_demo_1',
        expectedRevision: 2,
        patch: { files: { 'a.json': '{}' } },
        exam: 'demo-f',
      },
    });
  });

  it('forwards exam in runConfigValidationRpc and in ScenarioWalkthrough & ConfigInspector fallback session + RPC requests', async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const fetchMock = vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      calls.push({ url, method, body });
      if (url.startsWith('/api/lesson/session')) {
        return new Response(JSON.stringify({ ok: true, sessionId: 'ts_fallback_demo' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/a2ui/rpc') {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              passed: true,
              diagnostics: [],
              completed: false,
              currentStageId: 'stage_1',
              history: [],
            },
            surface: {
              surfaceId: body?.surfaceId ?? 's1',
              revision: 2,
              state: { completed: false, currentStageId: 'stage_1', history: [] },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    // Direct runConfigValidationRpc helper test
    await runConfigValidationRpc({
      surfaceId: 'stage_cfg_demo',
      validateArgs: {
        files: { 'mcp.json': '{}' },
        activeFileId: 'mcp.json',
        submissionId: 'sub_cfg_demo',
      },
      resolveSessionId: async () => 'ts_direct_demo',
      exam: 'demo-f',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(calls[0]).toMatchObject({
      url: '/api/a2ui/rpc',
      method: 'POST',
      body: {
        sessionId: 'ts_direct_demo',
        surfaceId: 'stage_cfg_demo',
        fn: 'validateConfig',
        exam: 'demo-f',
      },
    });

    // Mounted ScenarioWalkthrough & ConfigInspector fallback /api/lesson/session + /api/a2ui/rpc
    const env = installMiniDom('/lessons/topic-1-1-lesson-1', '?exam=demo-f');
    vi.stubGlobal('fetch', fetchMock);
    expect(resolveWidgetExamParam('demo-f')).toBe('demo-f');
    expect(resolveWidgetExamParam(null)).toBe('demo-f');

    const baseCallbacks: WidgetCallbacksValue = {
      onDraftChange: vi.fn(),
      onRunSimulation: vi.fn(),
      onStepSimulation: vi.fn(),
      onLabAction: vi.fn(),
      onSubmitConceptCheck: vi.fn(),
      onTriggerCheckpoint: vi.fn(),
      isTutorStreaming: false,
      exam: 'demo-f',
      dirtyDraftOverlay: {
        stage_sw_demo: { selectedChoiceId: 'c1' },
      },
    };

    const compiledSw = compileScenarioWalkthroughSurface({
      surfaceId: 'stage_sw_demo',
      title: 'Demo Walkthrough',
      stages: [
        {
          stage_id: 'stage_1',
          title: 'Decision 1',
          prompt_markdown: 'Pick an option',
          choices: [
            {
              choice_id: 'c1',
              label: 'Safe option',
              consequence_markdown: 'Good consequence',
              risk_level: 'low',
            },
            {
              choice_id: 'c2',
              label: 'Risky option',
              consequence_markdown: 'Bad consequence',
              risk_level: 'high',
            },
          ],
        },
      ],
    });
    const compiledCfg = compileConfigInspectorSurface({
      surfaceId: 'stage_cfg_fallback',
      title: 'Demo Config',
      configFormat: 'json',
      tabs: [
        {
          id: 'mcp',
          label: 'mcp.json',
          path: '.mcp.json',
          language: 'json',
          content: '{ "servers": {} }',
        },
      ],
    });

    const swBundle = makeComponentContextFromMessage(
      compiledSw.surfaceId,
      compiledSw.createSurfaceMessage
    );
    const cfgBundle = makeComponentContextFromMessage(
      compiledCfg.surfaceId,
      compiledCfg.createSurfaceMessage
    );

    let root: Root | null = null;
    try {
      const { createRoot } = await import('react-dom/client');
      root = createRoot(env.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(
          React.createElement(
            WidgetCallbacksContext.Provider,
            { value: baseCallbacks },
            React.createElement(
              React.Fragment,
              null,
              React.createElement(ScenarioWalkthroughView, {
                context: swBundle.context,
              }),
              React.createElement(ConfigInspectorView, {
                context: cfgBundle.context,
              })
            )
          )
        );
      });

      // Select first radio choice so Commit button is enabled
      const firstChoice = env.container.findAll(
        (el) => el.tagName === 'INPUT' && el.getAttribute('type') === 'radio'
      )[0];
      if (firstChoice) {
        await act(async () => {
          firstChoice.checked = true;
          firstChoice.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
          firstChoice.dispatchEvent(new MiniEvent('change', { bubbles: true }));
        });
      }

      calls.length = 0;
      const commitBtn = env.container.findByTestId('scenario-commit-choice');
      expect(commitBtn).not.toBeNull();
      await act(async () => {
        commitBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        calls.some(
          (c) =>
            c.method === 'GET' &&
            c.url === '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f'
        )
      ).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.url === '/api/a2ui/rpc' &&
            c.body?.fn === 'commitScenarioStage' &&
            c.body?.exam === 'demo-f'
        )
      ).toBe(true);

      calls.length = 0;
      const checkBtn = env.container.findByTestId('config-inspector-validate-btn');
      expect(checkBtn).not.toBeNull();
      await act(async () => {
        checkBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        calls.some(
          (c) =>
            c.method === 'GET' &&
            c.url === '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f'
        )
      ).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.url === '/api/a2ui/rpc' &&
            c.body?.fn === 'validateConfig' &&
            c.body?.exam === 'demo-f'
        )
      ).toBe(true);
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      swBundle.dispose();
      cfgBundle.dispose();
      env.cleanup();
    }
  });

  it('ProductionLessonWorkspace forwards exam on session, progress, draft state PATCH, keepalive flush, RPC, tutor, tutor/stop, and preserves exam on error-screen sign-in links', async () => {
    const env = installMiniDom('/lessons/topic-1-1-lesson-1', '?exam=demo-f');
    const calls: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | null;
      keepalive?: boolean;
    }> = [];
    const tutorStreamHandle: { close: (() => void) | null } = { close: null };

    const stageSurface: PersistedSurfaceDTO = {
      surfaceId: 'stage_asset_cfg_1',
      placement: 'stage',
      widgetKind: 'config_inspector',
      catalogId: 'ccaf.v1',
      title: 'Config check',
      revision: 1,
      isActiveStageTab: true,
      displayOrder: 0,
      assetId: 'asset_cfg_1',
      authoredContentSha256: 'sha_cfg_1',
      state: { files: { 'a.json': '{}' } },
      createSurfaceMessage: {
        version: '1.0',
        createSurface: {
          surfaceId: 'stage_asset_cfg_1',
          catalogId: 'ccaf.v1',
          components: [],
          dataModel: {},
        },
      },
    };

    const sessionPayload = {
      ok: true,
      sessionId: 'ts_lesson_demo_1',
      learnerId: 'learner_demo_1',
      pinnedContentReleaseId: 'rel_demo_1',
      lessonId: 'topic-1-1-lesson-1',
      lessonTitle: 'How agents loop',
      lessonLearnerTitle: 'How agents loop',
      topicId: 'demof-topic-1',
      topicTitle: 'Demo Topic 1',
      lessonPositionInTopic: 1,
      topicLessonCount: 2,
      beats: [
        {
          beatId: 'beat_1',
          title: 'Step 1',
          summary: 'Summary 1',
          bodyMarkdown: 'Body 1',
          starters: [],
          assetIds: ['asset_cfg_1'],
        },
        {
          beatId: 'beat_2',
          title: 'Step 2',
          summary: 'Summary 2',
          bodyMarkdown: 'Body 2',
          starters: [],
          assetIds: [],
        },
      ],
      progress: {
        lessonId: 'topic-1-1-lesson-1',
        status: 'in_progress',
        currentBeatIndex: 0,
        maxBeatIndexReached: 0,
        completedAt: null,
      },
      lessonView: 'step',
      quizQuestionIndex: 0,
      quizQuestions: [],
      surfaces: [stageSurface],
      messages: [],
      citations: [],
      stepSources: [],
      nextStep: {
        kind: 'course',
        label: 'Back to course',
        href: '/course?exam=demo-f',
      },
      assessmentLock: null,
      runningTurn: null,
      activeFixRound: null,
    };

    const fetchMock = vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      calls.push({ url, method, body, keepalive: init?.keepalive });

      if (url.startsWith('/api/lesson/session')) {
        return new Response(JSON.stringify(sessionPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/tutor/usage') {
        return new Response(JSON.stringify({ ok: true, used: 0, limit: 50 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/a2ui/surfaces/') && method === 'PATCH') {
        return new Response(
          JSON.stringify({
            ok: true,
            revision: 2,
            state: { files: { 'a.json': '{"x":1}' } },
            surface: { ...stageSurface, revision: 2, state: { files: { 'a.json': '{"x":1}' } } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/a2ui/rpc') {
        return new Response(
          JSON.stringify({
            ok: true,
            surface: stageSurface,
            result: { isCorrect: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/lesson/progress') {
        return new Response(
          JSON.stringify({
            ok: true,
            progress: { ...sessionPayload.progress, currentBeatIndex: 1, maxBeatIndexReached: 1 },
            lessonView: 'step',
            surfaces: [stageSurface],
            stepSources: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/tutor') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            tutorStreamHandle.close = () => {
              try {
                controller.close();
              } catch {
                // ignore
              }
            };
          },
          cancel() {
            tutorStreamHandle.close = null;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'X-Introspect-Turn-Id': 'turn_lesson_demo_1',
          },
        });
      }
      if (url === '/api/tutor/stop') {
        tutorStreamHandle.close?.();
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    let root: Root | null = null;
    try {
      const { createRoot } = await import('react-dom/client');
      root = createRoot(env.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(
          React.createElement(ProductionLessonWorkspace, {
            lessonId: 'topic-1-1-lesson-1',
            learnerEmail: 'learner@example.com',
            isGuest: false,
            initialExam: 'demo-f',
            showExamParam: true,
            isSharedLesson: true,
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // 1. Initial GET /api/lesson/session forwarded exam=demo-f
      expect(
        calls.some(
          (c) =>
            c.method === 'GET' &&
            c.url === '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f'
        )
      ).toBe(true);
      expect(hoisted.latestWidgetCallbacks?.exam).toBe('demo-f');

      // 2. Dirty draft + visibilitychange -> keepalive PATCH /api/a2ui/surfaces/.../state with exam='demo-f'
      await act(async () => {
        hoisted.latestWidgetCallbacks!.onDraftChange('stage_asset_cfg_1', {
          files: { 'a.json': '{"x":1}' },
        });
      });
      await act(async () => {
        env.doc.visibilityState = 'hidden';
        env.doc.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: false }));
        await Promise.resolve();
      });
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.url === '/api/a2ui/surfaces/stage_asset_cfg_1/state' &&
            c.keepalive === true &&
            c.body?.exam === 'demo-f'
        )
      ).toBe(true);

      // 3. Widget RPC -> POST /api/a2ui/rpc with exam='demo-f'
      await act(async () => {
        await hoisted.latestWidgetCallbacks!.onSubmitConceptCheck('stage_asset_cfg_1', 'a', 'sub_1');
      });
      expect(
        calls.some(
          (c) => c.url === '/api/a2ui/rpc' && c.body?.exam === 'demo-f'
        )
      ).toBe(true);

      // 4. Tutor send -> POST /api/tutor with exam='demo-f', then Stop -> POST /api/tutor/stop with exam='demo-f'
      const composer = env.container.findAll((el) => el.tagName === 'TEXTAREA')[0];
      expect(composer).toBeDefined();
      const setNativeValue = Object.getOwnPropertyDescriptor(
        MiniElement.prototype,
        'value'
      )!.set!;
      await act(async () => {
        env.doc.activeElement = composer!;
        composer!.dispatchEvent(new MiniEvent('focus', { bubbles: false }));
        composer!.dispatchEvent(new MiniEvent('focusin', { bubbles: true }));
        setNativeValue.call(composer!, 'Explain this loop');
        composer!.dispatchEvent(new MiniEvent('input', { bubbles: true }));
        composer!.dispatchEvent(new MiniEvent('change', { bubbles: true }));
      });
      await act(async () => {
        composer!.dispatchEvent(
          new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(calls.some((c) => c.url === '/api/tutor' && c.body?.exam === 'demo-f')).toBe(true);

      const stopBtn = env.container.findByTestId('tutor-stop-button');
      expect(stopBtn).not.toBeNull();
      const basePerfNow = performance.now();
      vi.spyOn(performance, 'now').mockImplementation(() => basePerfNow + 1000);
      await act(async () => {
        stopBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(calls.some((c) => c.url === '/api/tutor/stop' && c.body?.exam === 'demo-f')).toBe(true);

      // 5. Next step button -> POST /api/lesson/progress with exam='demo-f'
      const nextStepBtn = env.container
        .findAll((el) => el.tagName === 'BUTTON')
        .find((el) => el.textContent.includes('Next'));
      expect(nextStepBtn).toBeDefined();
      await act(async () => {
        nextStepBtn!.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        calls.some((c) => c.url === '/api/lesson/progress' && c.body?.exam === 'demo-f')
      ).toBe(true);

      // 6. Error screen preserves exam in guest sign-in & sign-up returnTo links
      await act(async () => {
        root!.unmount();
      });
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Database unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      root = createRoot(env.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(
          React.createElement(ProductionLessonWorkspace, {
            lessonId: 'demof-l1',
            learnerEmail: null,
            isGuest: true,
            initialExam: 'demo-f',
            showExamParam: true,
            isVisitorFirstLesson: true,
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      const errorLinks = env.container
        .findAll((el) => el.tagName === 'A')
        .map((el) => el.getAttribute('href'));
      expect(errorLinks).toContain('/sign-up?returnTo=%2Flessons%2Fdemof-l1%3Fexam%3Ddemo-f');
      expect(errorLinks).toContain('/sign-in?returnTo=%2Flessons%2Fdemof-l1%3Fexam%3Ddemo-f');
    } finally {
      tutorStreamHandle.close?.();
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      env.cleanup();
    }
  });
});
