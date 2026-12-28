import React, { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { OptionCards } from '@/components/a2ui/widgets/labs/controls';
import {
  ASK_ABOUT_REPLY,
  AskAboutButton,
  LabActions,
  LabFrame,
  ResetButton,
} from '@/components/a2ui/widgets/labs/LabFrame';
import { useLab } from '@/components/a2ui/widgets/labs/use-lab';
import type { PersistedSurfaceDTO, RpcResponse } from '@/lib/contracts';
import {
  LESSON_NO_ANSWER_MESSAGE,
  LessonActionError,
} from '@/lib/a2ui/step-resilience';
import { LAB_CHANGED_ELSEWHERE_MESSAGE } from '@/lib/labs/shared/form';

// ---------------------------------------------------------------------------
// Minimal spec-accurate DOM harness for React 19 createRoot in Vitest Node env.
// Models real browser focus rules: disabling or detaching document.activeElement
// drops focus to document.body, and calling focus() on a disabled/detached/
// non-focusable element is a no-op.
// ---------------------------------------------------------------------------

type ListenerEntry = {
  listener: (event: MiniEvent) => void;
  capture: boolean;
  once: boolean;
};

class MiniEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;
  detail = 0;
  private propagationStopped = false;

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; detail?: number }) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    this.cancelable = Boolean(init?.cancelable);
    this.detail = init?.detail ?? 0;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this.propagationStopped = true;
  }

  stopImmediatePropagation() {
    this.propagationStopped = true;
  }

  get _stopped() {
    return this.propagationStopped;
  }
}

class MiniMouseEvent extends MiniEvent {}

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null;
  private listeners = new Map<string, ListenerEntry[]>();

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

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur.nodeType === 9) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child);
    }
    if (value && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(value));
    }
  }

  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(refNode);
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
      const doc = this.ownerDocument ?? (this.nodeType === 9 ? (this as unknown as MiniDocument) : null);
      if (doc && doc.activeElement && child.contains(doc.activeElement)) {
        doc.dropFocusToBody();
      }
    }
    return child;
  }

  addEventListener(
    type: string,
    listener: (event: MiniEvent) => void,
    options?: boolean | { capture?: boolean; once?: boolean }
  ) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const once = typeof options === 'object' && Boolean(options?.once);
    const list = this.listeners.get(type) ?? [];
    list.push({ listener, capture, once });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    listener: (event: MiniEvent) => void,
    options?: boolean | { capture?: boolean }
  ) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => !(entry.listener === listener && entry.capture === capture))
    );
  }

  _invokeListeners(event: MiniEvent, capture: boolean) {
    const list = [...(this.listeners.get(event.type) ?? [])];
    for (const entry of list) {
      if (entry.capture !== capture) continue;
      if (entry.once) this.removeEventListener(event.type, entry.listener, { capture });
      event.currentTarget = this;
      entry.listener(event);
      if (event._stopped) break;
    }
  }

  dispatchEvent(event: MiniEvent): boolean {
    event.target = this;
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const win = this.ownerDocument?.defaultView;
    // Capture phase: window -> document -> ... -> target
    if (win) win._invokeListeners(event, true);
    for (let i = path.length - 1; i >= 0 && !event._stopped; i -= 1) {
      path[i]._invokeListeners(event, true);
    }
    // Target + bubble phase
    for (let i = 0; i < path.length && !event._stopped; i += 1) {
      if (i > 0 && !event.bubbles) break;
      path[i]._invokeListeners(event, false);
    }
    if (event.bubbles && win && !event._stopped) {
      win._invokeListeners(event, false);
    }
    return !event.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  private _data: string;
  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, '#text', ownerDocument);
    this._data = data;
  }
  get nodeValue() {
    return this._data;
  }
  set nodeValue(v: string) {
    this._data = v;
  }
  get data() {
    return this._data;
  }
  set data(v: string) {
    this._data = v;
  }
  override get textContent() {
    return this._data;
  }
  override set textContent(v: string) {
    this._data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, ownerDocument: MiniDocument) {
    super(8, '#comment', ownerDocument);
    this.data = data;
  }
}

function camelToDataAttr(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
}

function dataAttrToCamel(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

const NATIVELY_FOCUSABLE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);

class MiniElement extends MiniNode {
  readonly tagName: string;
  private readonly _attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  value = '';
  checked = false;
  type = '';
  name = '';
  private _disabled = false;
  readonly dataset: Record<string, string | undefined>;

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: (_, prop) =>
          typeof prop === 'string' ? this._attrs.get(camelToDataAttr(prop)) : undefined,
        set: (_, prop, val) => {
          if (typeof prop === 'string') {
            if (val === undefined) this._attrs.delete(camelToDataAttr(prop));
            else this._attrs.set(camelToDataAttr(prop), String(val));
          }
          return true;
        },
        deleteProperty: (_, prop) => {
          if (typeof prop === 'string') this._attrs.delete(camelToDataAttr(prop));
          return true;
        },
        ownKeys: () =>
          [...this._attrs.keys()]
            .filter((k) => k.startsWith('data-'))
            .map(dataAttrToCamel),
      }
    );
  }

  get disabled(): boolean {
    return this._disabled;
  }

  set disabled(val: boolean) {
    const next = Boolean(val);
    this._disabled = next;
    if (next) {
      this._attrs.set('disabled', '');
      if (this.ownerDocument?.activeElement === this) {
        this.ownerDocument.dropFocusToBody();
      }
    } else {
      this._attrs.delete('disabled');
    }
  }

  get className(): string {
    return this._attrs.get('class') ?? '';
  }

  set className(val: string) {
    this._attrs.set('class', val);
  }

  get id(): string {
    return this._attrs.get('id') ?? '';
  }

  set id(val: string) {
    this._attrs.set('id', val);
  }

  get tabIndex(): number {
    const raw = this._attrs.get('tabindex');
    if (raw !== undefined) {
      const parsed = Number.parseInt(raw, 10);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (NATIVELY_FOCUSABLE_TAGS.has(this.tagName)) return 0;
    if (this.tagName === 'A' && this._attrs.has('href')) return 0;
    return -1;
  }

  set tabIndex(val: number) {
    this._attrs.set('tabindex', String(val));
  }

  setAttribute(name: string, value: string) {
    const lower = name.toLowerCase();
    this._attrs.set(lower, String(value));
    if (lower === 'disabled') {
      this._disabled = true;
      if (this.ownerDocument?.activeElement === this) {
        this.ownerDocument.dropFocusToBody();
      }
    } else if (lower === 'value') {
      this.value = String(value);
    } else if (lower === 'type') {
      this.type = String(value);
    } else if (lower === 'name') {
      this.name = String(value);
    }
  }

  removeAttribute(name: string) {
    const lower = name.toLowerCase();
    this._attrs.delete(lower);
    if (lower === 'disabled') {
      this._disabled = false;
    }
  }

  getAttribute(name: string): string | null {
    const lower = name.toLowerCase();
    return this._attrs.has(lower) ? (this._attrs.get(lower) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this._attrs.has(name.toLowerCase());
  }

  getAttributeNames(): string[] {
    return [...this._attrs.keys()];
  }

  get attributes(): Array<{ name: string; value: string }> {
    return [...this._attrs.entries()].map(([name, value]) => ({ name, value }));
  }

  getBoundingClientRect() {
    return { top: 0, bottom: 40, left: 0, right: 120, width: 120, height: 40 };
  }

  private matchesSimple(rawSelector: string): boolean {
    let sel = rawSelector.trim();
    if (!sel) return false;
    const tagMatch = sel.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      sel = sel.slice(tagMatch[0].length);
    }
    while (sel.length > 0) {
      if (sel.startsWith(':not(:disabled)')) {
        if (this.disabled) return false;
        sel = sel.slice(':not(:disabled)'.length);
        continue;
      }
      if (sel.startsWith(':disabled')) {
        if (!this.disabled) return false;
        sel = sel.slice(':disabled'.length);
        continue;
      }
      const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)(?:(\$?)=["']([^"']*)["'])?\]/);
      if (attrMatch) {
        const [, attrName, op, expected] = attrMatch;
        const actual = this.getAttribute(attrName);
        if (op === undefined) {
          if (actual === null) return false;
        } else if (op === '$') {
          if (actual === null || !actual.endsWith(expected)) return false;
        } else if (actual !== expected) {
          return false;
        }
        sel = sel.slice(attrMatch[0].length);
        continue;
      }
      return false;
    }
    return true;
  }

  matches(selector: string): boolean {
    return selector.split(',').some((part) => this.matchesSimple(part));
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const out: MiniElement[] = [];
    const visit = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (parts.some((p) => child.matchesSimple(p))) out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  focus(_options?: { preventScroll?: boolean }) {
    if (!this.ownerDocument) return;
    if (!this.isConnected || this.disabled) return;
    if (this.closest('[inert], [hidden]')) return;
    const focusable = this.tabIndex >= 0 || this.hasAttribute('tabindex');
    if (!focusable) return;
    const prev = this.ownerDocument.activeElement;
    if (prev === this) return;
    this.ownerDocument.activeElement = this;
    if (prev && prev !== this.ownerDocument.body) {
      prev.dispatchEvent(new MiniEvent('blur', { bubbles: false }));
    }
  }
}

class MiniWindow extends MiniNode {
  document: MiniDocument;
  innerHeight = 850;
  HTMLElement = MiniElement;
  HTMLIFrameElement = class HTMLIFrameElement {};
  Element = MiniElement;
  Node = MiniNode;
  Event = MiniEvent;
  MouseEvent = MiniMouseEvent;
  private rafQueue: Array<() => void> = [];

  constructor(doc: MiniDocument) {
    super(0, '#window', doc);
    this.document = doc;
  }

  requestAnimationFrame(cb: (time: number) => void): number {
    this.rafQueue.push(() => cb(performance.now()));
    return this.rafQueue.length;
  }

  flushAnimationFrames() {
    while (this.rafQueue.length > 0) {
      const batch = this.rafQueue.splice(0, this.rafQueue.length);
      for (const cb of batch) cb();
    }
  }

  getComputedStyle() {
    return { overflowY: 'visible' };
  }
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement;
  defaultView: MiniWindow;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement('html', this);
    this.body = new MiniElement('body', this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
    this.defaultView = new MiniWindow(this);
  }

  dropFocusToBody() {
    const prev = this.activeElement;
    this.activeElement = this.body;
    if (prev && prev !== this.body) {
      prev.dispatchEvent(new MiniEvent('blur', { bubbles: false }));
    }
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }

  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }

  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

// ---------------------------------------------------------------------------
// Test harness mirroring ProductionLessonWorkspace + A2uiSurfaceHost + TurnsView
// ---------------------------------------------------------------------------

interface TestScreen {
  goal: string;
  reply: string | null;
  cards: Array<{ id: string; label: string }>;
  /** When true, hides Send to Claude to exercise Case B (pressed button unmounts). */
  hideSend?: boolean;
}

interface TestDraft {
  cardId: string | null;
}

type TestAction = { type: 'send' };

function cleanTestDraft(screen: TestScreen, raw: unknown): TestDraft {
  const cardId = (raw as { cardId?: unknown } | null)?.cardId;
  return {
    cardId: typeof cardId === 'string' && screen.cards.some((c) => c.id === cardId) ? cardId : null,
  };
}

interface SurfaceSnapshot {
  revision: number;
  state: {
    lab: {
      form: 'turns';
      actionCount: number;
      lastSubmissionId: string | null;
      screen: TestScreen;
    };
    labDraft: TestDraft;
    completed: boolean;
  };
}

const SURFACE_ID = 'stage_asset_focus_test';

function makeContext(dataModel: DataModel): ComponentContext {
  return {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: 'Focus test lab', statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: SURFACE_ID },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;
}

function TestLabView({
  context,
  afterActionMode = 'cards',
}: {
  context: ComponentContext;
  afterActionMode?: 'cards' | 'null';
}) {
  const sendBtn = useRef<HTMLButtonElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const lab = useLab<TestScreen, TestDraft, TestAction>(context, {
    kind: 'request_lab',
    cleanDraft: cleanTestDraft,
    afterAction: (action, next) =>
      action.type === 'reset'
        ? { focus: sendBtn.current, announce: 'Started again.' }
        : {
            focus:
              afterActionMode === 'null'
                ? null
                : (cardsRef.current?.querySelector<HTMLElement>('input') ?? null),
            announce: `Claude replies: ${next.screen.reply ?? 'done'}`,
          },
  });
  if (!lab) return null;
  const { screen, draft } = lab;
  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <p data-testid="lab-goal">{screen.goal}</p>
      {screen.hideSend ? (
        <div className="action-row">
          <ResetButton lab={lab} />
        </div>
      ) : (
        <LabActions
          lab={lab}
          label="Send to Claude"
          busyLabel="Sending"
          actionType="send"
          canAct={!screen.reply || draft.cardId !== null}
          actionRef={sendBtn}
        />
      )}
      {screen.reply && <AskAboutButton lab={lab} prompt={ASK_ABOUT_REPLY} />}
      {screen.cards.length > 0 && (
        <div ref={cardsRef}>
          <OptionCards
            options={screen.cards}
            value={draft.cardId}
            onChange={(cardId) => lab.setDraft({ cardId })}
            disabled={lab.busy}
          />
        </div>
      )}
    </LabFrame>
  );
}

interface HarnessController {
  setServerSurface: (next: SurfaceSnapshot) => void;
  setServerSurfaceAndClearOverlay: (next: SurfaceSnapshot) => void;
  setDirtyOverlay: (overlay: Record<string, Record<string, unknown>>) => void;
  getDirtyOverlay: () => Record<string, Record<string, unknown>>;
}

function createHarness(params: {
  initial: SurfaceSnapshot;
  initialOverlay?: Record<string, Record<string, unknown>>;
  afterActionMode?: 'cards' | 'null';
  onLabAction: (
    ctrl: HarnessController,
    request: { fn: 'runRequestLab' | 'runWhatIfLab'; args: Record<string, unknown>; submissionId: string }
  ) => Promise<RpcResponse>;
  onRefreshSurfaceState?: (ctrl: HarnessController) => Promise<PersistedSurfaceDTO | null>;
}) {
  const dataModel = new DataModel({ requestLab: params.initial.state });
  const context = makeContext(dataModel);
  const ctrlRef: { current: HarnessController | null } = { current: null };

  function Host() {
    const [surface, setSurface] = useState<SurfaceSnapshot>(params.initial);
    const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
      Record<string, Record<string, unknown>>
    >(params.initialOverlay ?? {});
    const overlayRef = useRef(dirtyDraftOverlay);
    overlayRef.current = dirtyDraftOverlay;

    ctrlRef.current = {
      setServerSurface: (next) => setSurface(next),
      setServerSurfaceAndClearOverlay: (next) => {
        setSurface(next);
        setDirtyDraftOverlay({});
      },
      setDirtyOverlay: (next) => setDirtyDraftOverlay(next),
      getDirtyOverlay: () => overlayRef.current,
    };

    // Mirrors A2uiSurfaceHost.tsx: pushes updated surface.createSurfaceMessage.dataModel
    // into DataModel inside a parent useEffect — AFTER child useLab's useEffect runs!
    const appliedRef = useRef<SurfaceSnapshot>(params.initial);
    useEffect(() => {
      if (appliedRef.current === surface) return;
      appliedRef.current = surface;
      dataModel.set('/', { requestLab: surface.state });
    }, [surface]);

    const callbacks: WidgetCallbacksValue = {
      onDraftChange: (surfaceId, patch) => {
        setDirtyDraftOverlay((prev) => ({
          ...prev,
          [surfaceId]: { ...(prev[surfaceId] ?? {}), ...patch },
        }));
      },
      onRunSimulation: () => {},
      onSubmitConceptCheck: () => {},
      onTriggerCheckpoint: () => {},
      isTutorStreaming: false,
      dirtyDraftOverlay,
      onClearSurfaceDraft: (surfaceId) => {
        setDirtyDraftOverlay((prev) => {
          const next = { ...prev };
          delete next[surfaceId];
          return next;
        });
      },
      onLabAction: (_surfaceId, request) => params.onLabAction(ctrlRef.current!, request),
      onRefreshSurfaceState: params.onRefreshSurfaceState
        ? () => params.onRefreshSurfaceState!(ctrlRef.current!)
        : undefined,
    };

    return (
      <WidgetCallbacksContext.Provider value={callbacks}>
        <div data-surface-id={SURFACE_ID}>
          <TestLabView context={context} afterActionMode={params.afterActionMode} />
        </div>
      </WidgetCallbacksContext.Provider>
    );
  }

  return { Host, getCtrl: () => ctrlRef.current! };
}

function toSurfaceDto(snapshot: SurfaceSnapshot): PersistedSurfaceDTO {
  return {
    surfaceId: SURFACE_ID,
    placement: 'stage',
    widgetKind: 'request_lab',
    catalogId: 'ccaf',
    title: 'Focus test lab',
    revision: snapshot.revision,
    state: snapshot.state,
    createSurfaceMessage: {},
  } as unknown as PersistedSurfaceDTO;
}

describe('useLab focus management across 409 conflicts, network errors, and actions (#138)', () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root;
  let savedGlobals: Record<string, unknown>;

  beforeEach(() => {
    doc = new MiniDocument();
    const win = doc.defaultView;
    const g = globalThis as Record<string, unknown>;
    savedGlobals = {
      window: g.window,
      document: g.document,
      HTMLElement: g.HTMLElement,
      Element: g.Element,
      Node: g.Node,
      Event: g.Event,
      MouseEvent: g.MouseEvent,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    };
    g.window = win;
    g.document = doc;
    g.HTMLElement = MiniElement;
    g.Element = MiniElement;
    g.Node = MiniNode;
    g.Event = MiniEvent;
    g.MouseEvent = MiniMouseEvent;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    container = doc.createElement('div');
    doc.body.appendChild(container);
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    await React.act(async () => {
      root.unmount();
    });
    const g = globalThis as Record<string, unknown>;
    for (const [k, v] of Object.entries(savedGlobals)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  });

  async function clickButton(el: MiniElement) {
    el.focus();
    await React.act(async () => {
      el.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
  }

  function nextTick(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('Case A: moves focus to the first usable enabled lab control (not BODY) when a 409 refresh disables the clicked Send button', async () => {
    const tab2Snapshot: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: 'tab2_sub',
          screen: {
            goal: 'Book a slot',
            reply: 'Asking to book',
            cards: [{ id: 'signed_up', label: 'Booked for 10:30' }],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    let rejectRpc!: (err: unknown) => void;
    let resolveRefresh!: (dto: PersistedSurfaceDTO) => void;

    const { Host, getCtrl } = createHarness({
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: 'tab1_sub',
            screen: {
              goal: 'Book a slot',
              reply: 'Checking calendar',
              cards: [
                { id: 'two_left', label: '10:30 is free' },
                { id: 'none_left', label: 'Friday is full' },
              ],
            },
          },
          labDraft: { cardId: 'none_left' },
          completed: false,
        },
      },
      initialOverlay: { [SURFACE_ID]: { labDraft: { cardId: 'none_left' } } },
      onLabAction: () =>
        new Promise<RpcResponse>((_, reject) => {
          rejectRpc = reject;
        }),
      onRefreshSurfaceState: () =>
        new Promise<PersistedSurfaceDTO | null>((resolve) => {
          resolveRefresh = (dto) => {
            getCtrl().setServerSurface(tab2Snapshot);
            resolve(dto);
          };
        }),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    expect(sendBtn.disabled).toBe(false);

    // 1. Click commits busy=true first (disabling Send and dropping focus to BODY, just like real fetch).
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);
    expect(doc.activeElement.tagName).toBe('BODY');

    // 2. Server returns 409, then GET /api/lesson/session resolves and queues setSurfaces(tab2Snapshot)
    //    in the same batch as useLab's finally { setBusy(false) }.
    await React.act(async () => {
      rejectRpc(new LessonActionError('server_error', LAB_CHANGED_ELSEWHERE_MESSAGE, 409));
      await nextTick();
      resolveRefresh(toSurfaceDto(tab2Snapshot));
      await nextTick();
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });

    // After Tab 2's state commits, cleanDraft drops stale "none_left", disabling Send to Claude.
    expect(sendBtn.disabled).toBe(true);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LAB_CHANGED_ELSEWHERE_MESSAGE
    );
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();
  });

  it('Case A2 (walk2 scenario): keeps focus on Send to Claude across 409 refresh and subsequent background PATCH clearDraft without a 1-frame disabled flicker', async () => {
    const tab2Snapshot: SurfaceSnapshot = {
      revision: 5,
      state: {
        lab: {
          form: 'turns',
          actionCount: 4,
          lastSubmissionId: 'tab2_done',
          screen: {
            goal: 'Book a slot',
            reply: 'Same program, same tools.',
            cards: [
              { id: 'two_left', label: '10:30 is free' },
              { id: 'none_left', label: 'Friday is full' },
            ],
          },
        },
        labDraft: { cardId: null },
        completed: true,
      },
    };

    let rejectRpc!: (err: unknown) => void;
    let resolveRefresh!: (dto: PersistedSurfaceDTO) => void;

    const { Host, getCtrl } = createHarness({
      initial: {
        revision: 4,
        state: {
          lab: {
            form: 'turns',
            actionCount: 3,
            lastSubmissionId: 'tab1_prev',
            screen: {
              goal: 'Book a slot',
              reply: "You're in.",
              cards: [
                { id: 'two_left', label: '10:30 is free' },
                { id: 'none_left', label: 'Friday is full' },
              ],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      initialOverlay: { [SURFACE_ID]: { labDraft: { cardId: 'two_left' } } },
      onLabAction: () =>
        new Promise<RpcResponse>((_, reject) => {
          rejectRpc = reject;
        }),
      onRefreshSurfaceState: () =>
        new Promise<PersistedSurfaceDTO | null>((resolve) => {
          resolveRefresh = (dto) => {
            getCtrl().setServerSurface(tab2Snapshot);
            resolve(dto);
          };
        }),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    expect(sendBtn.disabled).toBe(false);

    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);

    await React.act(async () => {
      rejectRpc(new LessonActionError('server_error', LAB_CHANGED_ELSEWHERE_MESSAGE, 409));
      await nextTick();
      resolveRefresh(toSurfaceDto(tab2Snapshot));
      await nextTick();
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(doc.activeElement).toBe(sendBtn);

    // Now simulate the background PATCH .../state 200 OK from ProductionLessonWorkspace:
    // setSurfaces(okBody.surface) + clearDraft(surfaceId) in the same React batch.
    const patchedSnapshot: SurfaceSnapshot = {
      revision: 6,
      state: {
        ...tab2Snapshot.state,
        labDraft: { cardId: 'two_left' },
      },
    };
    await React.act(async () => {
      getCtrl().setServerSurfaceAndClearOverlay(patchedSnapshot);
    });

    expect(sendBtn.disabled).toBe(false);
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement).toBe(sendBtn);
  });

  it('Case B: moves focus to a usable lab control (not BODY) when a 409 refresh unmounts the clicked button', async () => {
    const doneSnapshot: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: 'tab2_done',
          screen: {
            goal: 'Book a slot',
            reply: 'All done.',
            cards: [],
            hideSend: true,
          },
        },
        labDraft: { cardId: null },
        completed: true,
      },
    };

    let rejectRpc!: (err: unknown) => void;
    let resolveRefresh!: (dto: PersistedSurfaceDTO) => void;

    const { Host, getCtrl } = createHarness({
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: 'tab1_prev',
            screen: {
              goal: 'Book a slot',
              reply: null,
              cards: [],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: () =>
        new Promise<RpcResponse>((_, reject) => {
          rejectRpc = reject;
        }),
      onRefreshSurfaceState: () =>
        new Promise<PersistedSurfaceDTO | null>((resolve) => {
          resolveRefresh = (dto) => {
            getCtrl().setServerSurface(doneSnapshot);
            resolve(dto);
          };
        }),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);

    await React.act(async () => {
      rejectRpc(new LessonActionError('server_error', LAB_CHANGED_ELSEWHERE_MESSAGE, 409));
      await nextTick();
      resolveRefresh(toSurfaceDto(doneSnapshot));
      await nextTick();
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });

    expect(sendBtn.isConnected).toBe(false);
    expect(doc.querySelector('[data-testid="lab-act-button"]')).toBeNull();
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.isConnected).toBe(true);
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.dataset.testid).toBe('lab-reset-button');
  });

  it('Case C: returns focus to the pressed button after a network error, and moves to a usable control if lost-reply refresh hits a two-tab conflict', async () => {
    let mode: 'offline' | 'conflict' = 'offline';
    const tab2Snapshot: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: 'tab2_other',
          screen: {
            goal: 'Book a slot',
            reply: 'Tab 2 moved on',
            cards: [{ id: 'signed_up', label: 'Booked for 10:30' }],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    let rejectRpc!: (err: unknown) => void;
    let resolveRefresh!: (dto: PersistedSurfaceDTO) => void;

    const { Host, getCtrl } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: {
              goal: 'Book a slot',
              reply: null,
              cards: [],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: () =>
        new Promise<RpcResponse>((_, reject) => {
          if (mode === 'offline') rejectRpc = reject;
          else reject(new Error('Unexpected RPC call when lost-reply refresh saw another tab ahead'));
        }),
      onRefreshSurfaceState: () =>
        new Promise<PersistedSurfaceDTO | null>((resolve) => {
          resolveRefresh = (dto) => {
            getCtrl().setServerSurface(tab2Snapshot);
            resolve(dto);
          };
        }),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);
    await React.act(async () => {
      rejectRpc(new TypeError('Failed to fetch'));
      await nextTick();
    });

    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LESSON_NO_ANSWER_MESSAGE
    );
    expect(sendBtn.disabled).toBe(false);
    expect(doc.activeElement).toBe(sendBtn);

    // Second click checks server first because reply was lost; sees Tab 2 moved ahead,
    // which disables Send to Claude -> focus must move to a usable control, not BODY.
    mode = 'conflict';
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);
    await React.act(async () => {
      resolveRefresh(toSurfaceDto(tab2Snapshot));
      await nextTick();
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });

    expect(sendBtn.disabled).toBe(true);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LAB_CHANGED_ELSEWHERE_MESSAGE
    );
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();
  });

  it('Case C2: returns focus to the pressed button after a 400 LabActionError', async () => {
    let rejectRpc!: (err: unknown) => void;

    const { Host } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: { goal: 'Book a slot', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: () =>
        new Promise<RpcResponse>((_, reject) => {
          rejectRpc = reject;
        }),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(sendBtn.disabled).toBe(true);
    expect(doc.activeElement.tagName).toBe('BODY');

    await React.act(async () => {
      rejectRpc(new LessonActionError('server_error', 'Pick a reply card first.', 400));
      await nextTick();
    });

    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      'Pick a reply card first.'
    );
    expect(sendBtn.disabled).toBe(false);
    expect(doc.activeElement).toBe(sendBtn);
  });

  it('Case D: focuses afterAction target after a normal successful action, and falls back to a usable lab control if afterAction returns null', async () => {
    const nextSnapshot: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: 'sub_1',
          screen: {
            goal: 'Book a slot',
            reply: 'Checking calendar',
            cards: [
              { id: 'two_left', label: '10:30 is free' },
              { id: 'none_left', label: 'Friday is full' },
            ],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    const { Host } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: { goal: 'Book a slot', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: async (ctrl) => {
        ctrl.setServerSurfaceAndClearOverlay(nextSnapshot);
        return { ok: true, revision: 2, surface: toSurfaceDto(nextSnapshot) } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    await clickButton(sendBtn);

    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('two_left');
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Checking calendar'
    );
  });

  it('Case D2: falls back to a usable lab control (not BODY) when afterAction returns focus: null', async () => {
    const nextSnapshot: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: 'sub_1',
          screen: {
            goal: 'Book a slot',
            reply: 'All done.',
            cards: [],
          },
        },
        labDraft: { cardId: null },
        completed: true,
      },
    };

    const { Host } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: { goal: 'Book a slot', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      afterActionMode: 'null',
      onLabAction: async (ctrl) => {
        ctrl.setServerSurfaceAndClearOverlay(nextSnapshot);
        return { ok: true, revision: 2, surface: toSurfaceDto(nextSnapshot) } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    await clickButton(sendBtn);

    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.isConnected).toBe(true);
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();
  });

  it('Case D3: focuses Send to Claude after Reset completes', async () => {
    const resetSnapshot: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: 'sub_reset',
          screen: { goal: 'Book a slot', reply: null, cards: [] },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    const { Host } = createHarness({
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: 'sub_1',
            screen: {
              goal: 'Book a slot',
              reply: 'Checking calendar',
              cards: [{ id: 'two_left', label: '10:30 is free' }],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: async (ctrl) => {
        ctrl.setServerSurfaceAndClearOverlay(resetSnapshot);
        return {
          ok: true,
          revision: 3,
          surface: toSurfaceDto(resetSnapshot),
        } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const resetBtn = doc.querySelector('[data-testid="lab-reset-button"]')!;
    await clickButton(resetBtn);

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    expect(sendBtn.disabled).toBe(false);
    expect(doc.activeElement).toBe(sendBtn);
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Started again.'
    );
  });

  it('Case E1: sends a newly edited draft after lost-reply recovery instead of swallowing it (#138, #169, #170)', async () => {
    const sentRequests: Array<{ action: unknown; labDraft: unknown; actionCount: number; submissionId: string }> = [];
    let firstSubmissionId = '';

    const afterLostCommit: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: '',
          screen: {
            goal: 'Book a slot',
            reply: 'Reply for two_left',
            cards: [
              { id: 'two_left', label: '10:30 is free' },
              { id: 'none_left', label: 'Friday is full' },
            ],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };
    const afterEditedSend: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: 'sub_edited',
          screen: {
            goal: 'Book a slot',
            reply: 'Reply for none_left',
            cards: [
              { id: 'two_left', label: '10:30 is free' },
              { id: 'none_left', label: 'Friday is full' },
            ],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    const { Host } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: {
              goal: 'Book a slot',
              reply: 'Checking calendar',
              cards: [
                { id: 'two_left', label: '10:30 is free' },
                { id: 'none_left', label: 'Friday is full' },
              ],
            },
          },
          labDraft: { cardId: 'two_left' },
          completed: false,
        },
      },
      onLabAction: async (ctrl, request) => {
        sentRequests.push({
          action: request.args.action,
          labDraft: request.args.labDraft,
          actionCount: Number(request.args.actionCount),
          submissionId: request.submissionId,
        });
        if (sentRequests.length === 1) {
          firstSubmissionId = request.submissionId;
          afterLostCommit.state.lab.lastSubmissionId = firstSubmissionId;
          throw new LessonActionError('no_answer');
        }
        ctrl.setServerSurfaceAndClearOverlay(afterEditedSend);
        return {
          ok: true,
          revision: 3,
          surface: toSurfaceDto(afterEditedSend),
        } as unknown as RpcResponse;
      },
      onRefreshSurfaceState: async (ctrl) => {
        ctrl.setServerSurface(afterLostCommit);
        return toSurfaceDto(afterLostCommit);
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    // 1. Send with two_left: server commits it, but reply is dropped (no_answer).
    await clickButton(sendBtn);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LESSON_NO_ANSWER_MESSAGE
    );
    expect(sentRequests).toHaveLength(1);

    // 2. Learner edits their draft to none_left (valid on refreshed screen) and clicks Send again.
    const noneLeftLabel = doc.querySelector('[data-testid="lab-option-none_left"]')!;
    const noneLeftInput = noneLeftLabel.querySelector('input')!;
    await React.act(async () => {
      noneLeftInput.checked = true;
      noneLeftInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await clickButton(sendBtn);

    // Must NOT swallow the edited send: sends a second RPC with actionCount=1 and labDraft={cardId:'none_left'}.
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[1].actionCount).toBe(1);
    expect(sentRequests[1].labDraft).toEqual({ cardId: 'none_left' });
    expect(sentRequests[1].submissionId).not.toBe(firstSubmissionId);
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Reply for none_left'
    );
  });

  it('Case E2: clears stale edited draft and recovers when the edited draft no longer fits the refreshed screen (#138)', async () => {
    const sentRequests: Array<Record<string, unknown>> = [];
    const movedOnSnapshot: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: '',
          screen: {
            goal: 'Book a slot',
            reply: 'Ask to book 10:30',
            cards: [{ id: 'signed_up', label: 'Booked for 10:30' }],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };

    const { Host, getCtrl } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: {
              goal: 'Book a slot',
              reply: 'Checking calendar',
              cards: [
                { id: 'two_left', label: '10:30 is free' },
                { id: 'none_left', label: 'Friday is full' },
              ],
            },
          },
          labDraft: { cardId: 'two_left' },
          completed: false,
        },
      },
      onLabAction: async (_ctrl, request) => {
        sentRequests.push(request.args);
        movedOnSnapshot.state.lab.lastSubmissionId = request.submissionId;
        throw new LessonActionError('no_answer');
      },
      onRefreshSurfaceState: async (ctrl) => {
        ctrl.setServerSurface(movedOnSnapshot);
        return toSurfaceDto(movedOnSnapshot);
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    await clickButton(sendBtn);
    expect(sentRequests).toHaveLength(1);

    // Learner switches to none_left (which does NOT exist on movedOnSnapshot) and clicks Send.
    const noneLeftLabel = doc.querySelector('[data-testid="lab-option-none_left"]')!;
    const noneLeftInput = noneLeftLabel.querySelector('input')!;
    await React.act(async () => {
      noneLeftInput.checked = true;
      noneLeftInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await clickButton(sendBtn);

    // Must NOT send an invalid RPC; clears the stale overlay and shows the recovered screen.
    expect(sentRequests).toHaveLength(1);
    expect(getCtrl().getDirtyOverlay()[SURFACE_ID]).toBeUndefined();
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Ask to book 10:30'
    );
  });

  it('Case E3: clears lostRef before sending a follow-up Reset so a lost reply on Reset tracks Reset instead of the old Send (#138)', async () => {
    const sent: Array<{ action: unknown; actionCount: number; submissionId: string }> = [];
    const afterSend: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: '',
          screen: {
            goal: 'Book a slot',
            reply: 'Checking calendar',
            cards: [{ id: 'two_left', label: '10:30 is free' }],
          },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };
    const afterReset: SurfaceSnapshot = {
      revision: 3,
      state: {
        lab: {
          form: 'turns',
          actionCount: 2,
          lastSubmissionId: '',
          screen: { goal: 'Book a slot', reply: null, cards: [] },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };
    let refreshCount = 0;

    const { Host } = createHarness({
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'turns',
            actionCount: 0,
            lastSubmissionId: null,
            screen: { goal: 'Book a slot', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      onLabAction: async (_ctrl, request) => {
        sent.push({
          action: request.args.action,
          actionCount: Number(request.args.actionCount),
          submissionId: request.submissionId,
        });
        if (sent.length === 1) {
          afterSend.state.lab.lastSubmissionId = request.submissionId;
        } else if (sent.length === 2) {
          afterReset.state.lab.lastSubmissionId = request.submissionId;
        }
        throw new LessonActionError('no_answer');
      },
      onRefreshSurfaceState: async (ctrl) => {
        refreshCount += 1;
        const snap = refreshCount === 1 ? afterSend : afterReset;
        ctrl.setServerSurface(snap);
        return toSurfaceDto(snap);
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // 1. Send commits on server, reply is lost.
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(sent).toHaveLength(1);

    // 2. Learner presses Reset -> refreshes, sees Send committed, clears lostRef, sends Reset at actionCount=1 -> Reset reply is also lost.
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(sent).toHaveLength(2);
    expect(sent[1].action).toEqual({ type: 'reset' });
    expect(sent[1].actionCount).toBe(1);

    // 3. Learner presses Reset again -> refreshes, recognizes Reset's submissionId (NOT old Send's), finishes without a 3rd RPC!
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(sent).toHaveLength(2);
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Started again.'
    );
  });
});
