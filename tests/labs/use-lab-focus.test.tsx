import React, { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { ProgramSendsBox } from '@/components/a2ui/widgets/labs/boxes';
import { BuildView } from '@/components/a2ui/widgets/labs/BuildView';
import { ChangeAFactView } from '@/components/a2ui/widgets/labs/ChangeAFactView';
import { OptionCards, firstFocusableInput } from '@/components/a2ui/widgets/labs/controls';
import { GuessAndRunView } from '@/components/a2ui/widgets/labs/GuessAndRunView';
import {
  ASK_ABOUT_REPLY,
  AskAboutButton,
  LabActions,
  LabFrame,
  ResetButton,
} from '@/components/a2ui/widgets/labs/LabFrame';
import { SizeView } from '@/components/a2ui/widgets/labs/SizeView';
import { TurnsView } from '@/components/a2ui/widgets/labs/TurnsView';
import { useLab } from '@/components/a2ui/widgets/labs/use-lab';
import type { BuildScreen } from '@/lib/labs/request-lab/build/types';
import type { SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import type { ChangeAFactScreen } from '@/lib/labs/what-if-lab/change-a-fact/types';
import type { GuessAndRunScreen } from '@/lib/labs/what-if-lab/guess-and-run/types';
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
  clientX: number | undefined;
  clientY: number | undefined;
  key = '';
  private propagationStopped = false;

  constructor(
    type: string,
    init?: {
      bubbles?: boolean;
      cancelable?: boolean;
      detail?: number;
      clientX?: number;
      clientY?: number;
      key?: string;
    }
  ) {
    this.type = type;
    this.bubbles = Boolean(init?.bubbles);
    this.cancelable = Boolean(init?.cancelable);
    this.detail = init?.detail ?? 0;
    this.clientX = init?.clientX;
    this.clientY = init?.clientY;
    this.key = init?.key ?? '';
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
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  _rect: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null = null;
  private _disabled = false;
  readonly dataset: Record<string, string | undefined>;

  get type(): string {
    return this._attrs.get('type') ?? '';
  }

  set type(val: string) {
    this._attrs.set('type', String(val));
  }

  get name(): string {
    return this._attrs.get('name') ?? '';
  }

  set name(val: string) {
    this._attrs.set('name', String(val));
  }

  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null;
  }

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
    if (this._rect) return { ...this._rect };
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
      if (sel.startsWith(':checked')) {
        if (!this.checked) return false;
        sel = sel.slice(':checked'.length);
        continue;
      }
      const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)(?:([\$\^]?)=["']([^"']*)["'])?\]/);
      if (attrMatch) {
        const [, attrName, op, rawExpected] = attrMatch;
        const expected = rawExpected !== undefined ? rawExpected.replace(/\\(.)/g, '$1') : undefined;
        const actual = this.getAttribute(attrName);
        if (op === undefined) {
          if (actual === null) return false;
        } else if (op === '$') {
          if (actual === null || !actual.endsWith(expected!)) return false;
        } else if (op === '^') {
          if (actual === null || !actual.startsWith(expected!)) return false;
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

  private matchesChain(chain: string): boolean {
    const tokens: string[] = [];
    let current = '';
    let bracketDepth = 0;
    for (const ch of chain.trim()) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      if (/\s/.test(ch) && bracketDepth === 0) {
        if (current) {
          tokens.push(current);
          current = '';
        }
      } else {
        current += ch;
      }
    }
    if (current) tokens.push(current);
    if (tokens.length === 0) return false;
    if (!this.matchesSimple(tokens[tokens.length - 1])) return false;
    let cur: MiniNode | null = this.parentNode;
    for (let i = tokens.length - 2; i >= 0; i -= 1) {
      let matched = false;
      while (cur) {
        if (cur instanceof MiniElement && cur.matchesSimple(tokens[i])) {
          matched = true;
          cur = cur.parentNode;
          break;
        }
        cur = cur.parentNode;
      }
      if (!matched) return false;
    }
    return true;
  }

  matches(selector: string): boolean {
    return selector.split(',').some((part) => this.matchesChain(part));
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
          if (parts.some((p) => child.matchesChain(p))) out.push(child);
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
  scrollY = 0;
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

  scrollTo(optionsOrX: number | { top?: number }, y?: number) {
    if (typeof optionsOrX === 'number') {
      this.scrollY = y ?? 0;
    } else if (typeof optionsOrX?.top === 'number') {
      this.scrollY = optionsOrX.top;
    }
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

  getComputedStyle(el?: MiniElement) {
    return { overflowY: el?.style.overflowY ?? 'visible' };
  }
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  scrollingElement: MiniElement;
  activeElement: MiniElement;
  defaultView: MiniWindow;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement('html', this);
    this.scrollingElement = this.documentElement;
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

  // -------------------------------------------------------------------------
  // Cluster lab-ui-focus-and-visuals tests (#8, #10, #13-#15, #25-#30, #44, #48-#51, #55-#83)
  // -------------------------------------------------------------------------

  function createGenericLabHarness<TScreen, TDraft>(params: {
    kind: 'request_lab' | 'what_if_lab';
    form: string;
    surfaceId?: string;
    initial: {
      revision: number;
      state: {
        lab: {
          form: string;
          actionCount: number;
          lastSubmissionId: string | null;
          screen: TScreen;
        };
        labDraft: TDraft;
        completed: boolean;
      };
    };
    renderView: (context: ComponentContext) => React.ReactNode;
    onLabAction: (
      ctrl: {
        setServerState: (next: {
          revision: number;
          state: {
            lab: {
              form: string;
              actionCount: number;
              lastSubmissionId: string | null;
              screen: TScreen;
            };
            labDraft: TDraft;
            completed: boolean;
          };
        }) => void;
        setSurfaceId: (id: string) => void;
      },
      request: {
        fn: 'runRequestLab' | 'runWhatIfLab';
        args: Record<string, unknown>;
        submissionId: string;
      }
    ) => Promise<RpcResponse>;
    onRefreshSurfaceState?: (ctrl: {
      setServerState: (next: {
        revision: number;
        state: {
          lab: {
            form: string;
            actionCount: number;
            lastSubmissionId: string | null;
            screen: TScreen;
          };
          labDraft: TDraft;
          completed: boolean;
        };
      }) => void;
    }) => Promise<PersistedSurfaceDTO | null>;
  }) {
    const stateKey = params.kind === 'request_lab' ? 'requestLab' : 'whatIfLab';
    const statePath = `/${stateKey}`;
    const dataModel = new DataModel({ [stateKey]: params.initial.state });
    const ctrlRef: {
      current: {
        setServerState: (next: typeof params.initial) => void;
        setSurfaceId: (id: string) => void;
      } | null;
    } = { current: null };

    function Host() {
      const [surfaceId, setSurfaceId] = useState(params.surfaceId ?? SURFACE_ID);
      const [surface, setSurface] = useState(params.initial);
      const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
        Record<string, Record<string, unknown>>
      >({});

      ctrlRef.current = {
        setServerState: (next) => {
          setSurface(next);
          setDirtyDraftOverlay({});
        },
        setSurfaceId,
      };

      const appliedRef = useRef(params.initial);
      useEffect(() => {
        if (appliedRef.current === surface) return;
        appliedRef.current = surface;
        dataModel.set('/', { [stateKey]: surface.state });
      }, [surface]);

      const context = {
        componentModel: {
          id: 'root',
          type: params.kind === 'request_lab' ? 'RequestLab' : 'WhatIfLab',
          properties: { title: 'Test lab', statePath },
        },
        dataContext: {
          surface: { id: surfaceId },
          dataModel,
          resolveDynamicValue: (v: unknown) => v,
        },
      } as unknown as ComponentContext;

      const callbacks: WidgetCallbacksValue = {
        onDraftChange: (sid, patch) => {
          setDirtyDraftOverlay((prev) => ({
            ...prev,
            [sid]: { ...(prev[sid] ?? {}), ...patch },
          }));
        },
        onRunSimulation: () => {},
        onSubmitConceptCheck: () => {},
        onTriggerCheckpoint: () => {},
        isTutorStreaming: false,
        dirtyDraftOverlay,
        onClearSurfaceDraft: (sid) => {
          setDirtyDraftOverlay((prev) => {
            const next = { ...prev };
            delete next[sid];
            return next;
          });
        },
        onLabAction: (_sid, request) => params.onLabAction(ctrlRef.current!, request),
        onRefreshSurfaceState: params.onRefreshSurfaceState
          ? () => params.onRefreshSurfaceState!(ctrlRef.current!)
          : undefined,
      };

      return (
        <WidgetCallbacksContext.Provider value={callbacks}>
          <div data-testid="lesson-teaching-pane" data-surface-id={surfaceId}>
            {params.renderView(context)}
          </div>
        </WidgetCallbacksContext.Provider>
      );
    }

    return { Host, getCtrl: () => ctrlRef.current! };
  }

  function setRect(el: MiniElement | null, top: number, bottom: number) {
    if (!el) throw new Error('Expected element to set rect');
    el._rect = { top, bottom, left: 0, right: 640, width: 640, height: bottom - top };
  }

  function configureScrollPane(
    pane: MiniElement,
    { top = 56, height = 733, scrollHeight = 2000, scrollTop = 0 } = {}
  ) {
    pane.style.overflowY = 'auto';
    pane.clientHeight = height;
    pane.scrollHeight = scrollHeight;
    pane.scrollTop = scrollTop;
    pane._rect = { top, bottom: top + height, left: 0, right: 712, width: 712, height };
  }

  it('(#8) suppresses a second pointer click within 500 ms and 24 px even if layout shifted a different action control under the finger, while allowing distant clicks and keyboard actions', async () => {
    const sentActions: unknown[] = [];
    const baseFindScreen: ChangeAFactScreen = {
      phase: 'find',
      task: 'Click the sentence that decides.',
      sentences: [
        { id: 'reader', text: 'A reader asks for books.' },
        { id: 'search', text: 'The search stopped early.' },
      ],
      clickedSentenceId: 'search',
      facts: null,
      answers: [
        { id: 'retry', text: 'Retryable error' },
        { id: 'empty', text: 'Empty list' },
      ],
      bestAnswerId: 'retry',
      pickedAnswerId: null,
      reply: { tone: 'right', text: 'Good catch.' },
      solved: true,
      round: null,
      roundStart: null,
      summary: null,
    };
    const switchScreen: ChangeAFactScreen = {
      ...baseFindScreen,
      phase: 'switch',
      task: 'Change one fact so B becomes best.',
      facts: {
        search: { start: 'The search stopped early.', other: 'The search finished.', state: 'start' },
      },
      reply: null,
      solved: false,
    };

    const { Host } = createGenericLabHarness<ChangeAFactScreen, Record<string, never>>({
      kind: 'what_if_lab',
      form: 'change_a_fact',
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'change_a_fact',
            actionCount: 1,
            lastSubmissionId: 's1',
            screen: baseFindScreen,
          },
          labDraft: {},
          completed: false,
        },
      },
      renderView: (context) => <ChangeAFactView context={context} />,
      onLabAction: async (ctrl, req) => {
        sentActions.push(req.args.action);
        const nextSnap = {
          revision: 3,
          state: {
            lab: {
              form: 'change_a_fact',
              actionCount: sentActions.length + 1,
              lastSubmissionId: req.submissionId,
              screen: switchScreen,
            },
            labDraft: {},
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 3, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // Click 1: pointerdown at (140, 520) on Next question
    const nextBtn = doc.querySelector('[data-testid="lab-next-button"]')!;
    await React.act(async () => {
      nextBtn.dispatchEvent(
        new MiniMouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 140, clientY: 520 })
      );
      nextBtn.dispatchEvent(
        new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 140, clientY: 520 })
      );
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(sentActions).toEqual([{ type: 'next' }]);

    // Click 2 (immediately after, within 24 px): layout shifted fact radio under (148, 526)
    const otherFactInput = doc.querySelector('[data-testid="lab-card-search-other"] input')!;
    await React.act(async () => {
      otherFactInput.dispatchEvent(
        new MiniMouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 148, clientY: 526 })
      );
      otherFactInput.checked = true;
      otherFactInput.dispatchEvent(
        new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0, clientX: 0, clientY: 0 })
      );
    });
    expect(sentActions).toHaveLength(1);

    // Keyboard action right after (keydown clears pointer coords) MUST be allowed
    await React.act(async () => {
      otherFactInput.dispatchEvent(
        new MiniEvent('keydown', { bubbles: true, cancelable: true, key: ' ' })
      );
      otherFactInput.checked = true;
      otherFactInput.dispatchEvent(
        new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
      );
    });
    expect(sentActions).toHaveLength(2);
    expect(sentActions[1]).toEqual({ type: 'switch_fact', factId: 'search', to: 'other' });
  });

  it('(#10) clears lostRef after refresh proves prior action did not run, after background actionCount advance, and when surfaceId changes', async () => {
    const sent: Array<{ action: unknown; submissionId: string; actionCount: number }> = [];
    let failMode: 'drop' | 'ok' = 'drop';
    let refreshSnapshot: SurfaceSnapshot = {
      revision: 1,
      state: {
        lab: {
          form: 'turns',
          actionCount: 0,
          lastSubmissionId: null,
          screen: { goal: 'Book', reply: null, cards: [] },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };
    let refreshCalls = 0;

    const { Host, getCtrl } = createGenericLabHarness<TestScreen, TestDraft>({
      kind: 'request_lab',
      form: 'turns',
      initial: refreshSnapshot,
      renderView: (context) => <TestLabView context={context} />,
      onLabAction: async (ctrl, req) => {
        sent.push({
          action: req.args.action,
          submissionId: req.submissionId,
          actionCount: Number(req.args.actionCount),
        });
        if (failMode === 'drop') {
          throw new LessonActionError('no_answer');
        }
        const committed: SurfaceSnapshot = {
          revision: 5,
          state: {
            lab: {
              form: 'turns',
              actionCount: Number(req.args.actionCount) + 1,
              lastSubmissionId: req.submissionId,
              screen: { goal: 'Book', reply: 'Committed', cards: [] },
            },
            labDraft: { cardId: null },
            completed: false,
          },
        };
        ctrl.setServerState(committed);
        return { ok: true, revision: 5, surface: toSurfaceDto(committed) } as unknown as RpcResponse;
      },
      onRefreshSurfaceState: async () => {
        refreshCalls += 1;
        return toSurfaceDto(refreshSnapshot);
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // 1. Send fails before reaching server (no_answer) -> lostRef holds Send (sub_1, actionCount=0).
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(sent).toHaveLength(1);

    // 2. Learner clicks Reset -> refresh proves Send did NOT run (actionCount still 0, lastSubmissionId null).
    //    lostRef MUST be cleared before Reset runs, so when Reset ALSO loses its reply, lostRef tracks Reset (sub_2)!
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(refreshCalls).toBe(1);
    expect(sent).toHaveLength(2);
    const resetSubId = sent[1].submissionId;

    // 3. Reset actually committed on server; next Reset refreshes and sees resetSubId -> recovers cleanly without LAB_CHANGED_ELSEWHERE_MESSAGE!
    refreshSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: resetSubId,
          screen: { goal: 'Book', reply: null, cards: [] },
        },
        labDraft: { cardId: null },
        completed: false,
      },
    };
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(refreshCalls).toBe(2);
    expect(sent).toHaveLength(2);
    expect(doc.querySelector('[data-testid="lab-error"]')).toBeNull();

    // 4. Commit actionCount=1 locally, then fail a new Send (actionCount=1), then background refresh advances actionCount=2 -> lostRef clears so next click skips refresh!
    await React.act(async () => {
      getCtrl().setServerState(refreshSnapshot);
    });
    failMode = 'drop';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(sent).toHaveLength(3);

    // Background refresh updates state to actionCount=2
    await React.act(async () => {
      getCtrl().setServerState({
        revision: 3,
        state: {
          lab: {
            form: 'turns',
            actionCount: 2,
            lastSubmissionId: 'bg_sub',
            screen: { goal: 'Book', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      });
    });

    const refreshBefore = refreshCalls;
    failMode = 'ok';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(refreshCalls).toBe(refreshBefore);
    expect(sent).toHaveLength(4);
    expect(sent[3].actionCount).toBe(2);

    // 5. Fail another Send, then change surfaceId -> lostRef clears so next click skips refresh!
    failMode = 'drop';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    await React.act(async () => {
      getCtrl().setSurfaceId('stage_asset_other_step');
    });
    const refreshBeforeSurfaceChange = refreshCalls;
    failMode = 'ok';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(refreshCalls).toBe(refreshBeforeSurfaceChange);
  });

  it('(#14, #27, #28) firstFocusableInput targets the :checked radio across GuessAndRunView reset, ChangeAFactView Next into R2/R3, SizeView reset, and TurnsView Send', async () => {
    // 1. Direct helper check on OptionCards where option 2 is checked
    const helperRoot = doc.createElement('div');
    doc.body.appendChild(helperRoot);
    const helperReactRoot = createRoot(helperRoot as unknown as HTMLElement);
    await React.act(async () => {
      helperReactRoot.render(
        <OptionCards
          options={[
            { id: 'opt1', label: 'One' },
            { id: 'opt2', label: 'Two' },
            { id: 'opt3', label: 'Three' },
          ]}
          value="opt2"
          onChange={() => {}}
        />
      );
    });
    const focusedHelper = firstFocusableInput(helperRoot as unknown as HTMLElement);
    expect((focusedHelper as unknown as MiniElement)?.value).toBe('opt2');
    await React.act(async () => {
      helperReactRoot.unmount();
    });
    doc.body.removeChild(helperRoot);

    // 2. GuessAndRunView Reset focuses :checked starting radio (lock_business, not lock_transient)
    const guessScreen: GuessAndRunScreen = {
      goal: 'Make every case right',
      controls: [
        {
          type: 'options',
          id: 'cause_1_cat',
          label: 'Category',
          start: 'lock_business',
          options: [
            { id: 'lock_transient', label: 'transient' },
            { id: 'lock_validation', label: 'validation' },
            { id: 'lock_business', label: 'business' },
          ],
        },
      ],
      guess: {
        label: 'Guess',
        options: [
          { id: 'all', label: 'All' },
          { id: 'none', label: 'None' },
        ],
      },
      rows: [{ id: 'r1', title: 'Row 1', detail: null }],
      run: null,
    };
    const guessHarness = createGenericLabHarness<
      GuessAndRunScreen,
      { settings: Record<string, string>; guess: string | null }
    >({
      kind: 'what_if_lab',
      form: 'guess_and_run',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'guess_and_run', actionCount: 1, lastSubmissionId: 'g1', screen: guessScreen },
          labDraft: { settings: { cause_1_cat: 'lock_transient' }, guess: null },
          completed: false,
        },
      },
      renderView: (context) => <GuessAndRunView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: {
              form: 'guess_and_run',
              actionCount: 2,
              lastSubmissionId: req.submissionId,
              screen: guessScreen,
            },
            labDraft: { settings: { cause_1_cat: 'lock_business' }, guess: null },
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<guessHarness.Host />);
    });
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('lock_business');

    // 3. ChangeAFactView Next into R2 focuses checked lab-card-search-other (not unchecked lab-card-search-start)
    const r1TrickSolved: ChangeAFactScreen = {
      phase: 'trick',
      task: 'Which answer is best now?',
      sentences: [{ id: 'search', text: 'The search stopped early.' }],
      clickedSentenceId: null,
      facts: {
        search: { start: 'The search stopped early.', other: 'The search finished.', state: 'other' },
      },
      answers: [
        { id: 'retry', text: 'Retryable error' },
        { id: 'empty', text: 'Empty list' },
      ],
      bestAnswerId: 'empty',
      pickedAnswerId: 'empty',
      reply: { tone: 'right', text: 'Still B.' },
      solved: true,
      round: 1,
      roundStart: { search: 'other' },
      summary: null,
    };
    const r2Switch: ChangeAFactScreen = {
      ...r1TrickSolved,
      phase: 'switch',
      task: 'Change one fact so C becomes best.',
      pickedAnswerId: null,
      reply: null,
      solved: false,
    };
    const factHarness = createGenericLabHarness<ChangeAFactScreen, Record<string, never>>({
      kind: 'what_if_lab',
      form: 'change_a_fact',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'change_a_fact', actionCount: 1, lastSubmissionId: 'f1', screen: r1TrickSolved },
          labDraft: {},
          completed: false,
        },
      },
      renderView: (context) => <ChangeAFactView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'change_a_fact', actionCount: 2, lastSubmissionId: req.submissionId, screen: r2Switch },
            labDraft: {},
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<factHarness.Host />);
    });
    await clickButton(doc.querySelector('[data-testid="lab-next-button"]')!);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('search-other');

    // 4. SizeView Reset focuses checked radio option when start is option 2 ("middle")
    const sizeScreen: SizeScreen = {
      goal: 'Offer a pitch',
      limitTokens: 200000,
      controls: [
        {
          type: 'options',
          id: 'condition',
          label: 'Condition',
          start: 'middle',
          options: [
            { id: 'first', label: 'At the start' },
            { id: 'middle', label: 'In the middle' },
            { id: 'last', label: 'At the end' },
          ],
        },
      ],
      parts: [
        { id: 'rules', name: 'Rules', pieces: [{ text: '{}', tokens: 100 }] },
      ],
      reply: null,
    };
    const sizeHarness = createGenericLabHarness<
      SizeScreen,
      { settings: Record<string, string>; changed: boolean }
    >({
      kind: 'request_lab',
      form: 'size',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'size', actionCount: 1, lastSubmissionId: 'sz1', screen: sizeScreen },
          labDraft: { settings: { condition: 'first' }, changed: false },
          completed: false,
        },
      },
      renderView: (context) => <SizeView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'size', actionCount: 2, lastSubmissionId: req.submissionId, screen: sizeScreen },
            labDraft: { settings: { condition: 'middle' }, changed: false },
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<sizeHarness.Host />);
    });
    await clickButton(doc.querySelector('[data-testid="lab-reset-button"]')!);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('middle');

    // 5. useLab firstUsableControl fallback targets :checked radio when clicked button disables and afterAction returns focus: null
    function FallbackView({ context }: { context: ComponentContext }) {
      const lab = useLab<SizeScreen, { settings: Record<string, string>; changed: boolean }, { type: 'send' }>(
        context,
        {
          kind: 'request_lab',
          cleanDraft: (_s, raw) => {
            const d = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
            return {
              settings:
                typeof d.settings === 'object' && d.settings !== null
                  ? (d.settings as Record<string, string>)
                  : { condition: 'middle' },
              changed: false,
            };
          },
          afterAction: () => ({ focus: null }),
        }
      );
      if (!lab) return null;
      return (
        <div data-testid="request-lab-widget">
          <fieldset>
            <label>
              <input type="radio" name="fallback-radio" value="first" checked={lab.draft.settings.condition === 'first'} onChange={() => {}} />
              First
            </label>
            <label>
              <input type="radio" name="fallback-radio" value="middle" checked={lab.draft.settings.condition === 'middle'} onChange={() => {}} />
              Middle
            </label>
          </fieldset>
          <button
            type="button"
            data-testid="fallback-send"
            disabled={lab.actionCount > 0}
            onClick={(e) => void lab.act({ type: 'send' }, e)}
          >
            Send
          </button>
        </div>
      );
    }
    const fallbackHarness = createGenericLabHarness<
      SizeScreen,
      { settings: Record<string, string>; changed: boolean }
    >({
      kind: 'request_lab',
      form: 'size',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'size', actionCount: 0, lastSubmissionId: null, screen: sizeScreen },
          labDraft: { settings: { condition: 'middle' }, changed: false },
          completed: false,
        },
      },
      renderView: (context) => <FallbackView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'size', actionCount: 1, lastSubmissionId: req.submissionId, screen: sizeScreen },
            labDraft: { settings: { condition: 'middle' }, changed: false },
            completed: true,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<fallbackHarness.Host />);
    });
    await clickButton(doc.querySelector('[data-testid="fallback-send"]')!);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('middle');
  });

  it('(#13, #25, #48-#50, #55-#56, #64, #75-#76) TurnsView reveals replyNote + cards on Send, reveals cards on card pick, and updates pathEnded label + rewind sent-line', async () => {
    let fakeNow = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
    const initialTurns: TurnsScreen = {
      goal: 'Follow the loop',
      intro: 'Your program has two tools.',
      choicesLabel: 'What does the tool return?',
      messages: [{ name: "Ana's message", code: '{"role":"user","content":"Hi"}' }],
      reply: null,
      cards: [],
      cardsFollow: [],
      cardsReplyId: null,
      pathEnded: false,
      chosenLabels: [],
      endedPaths: [],
      allPathsTaken: false,
      sentCount: 0,
      resendNote: null,
    };
    const afterSend1: TurnsScreen = {
      ...initialTurns,
      reply: { code: '{"role":"assistant","content":[]}', note: 'Claude asked your program to run check_slots.' },
      cards: [
        { id: 'free', label: '10:30 is free', message: { name: 'Tool result', code: '{"ok":true}' } },
        { id: 'full', label: 'Friday is full', message: { name: 'Tool result', code: '{"ok":false}' } },
      ],
      cardsFollow: [
        ...initialTurns.messages,
        { name: "Claude's request", code: '{"role":"assistant","content":[]}' },
      ],
      cardsReplyId: 'check',
      sentCount: 1,
    };
    const afterPathAEnded: TurnsScreen = {
      ...afterSend1,
      messages: [
        ...afterSend1.cardsFollow,
        afterSend1.cards[0].message,
        { name: "Claude's request", code: '{"book":true}' },
        { name: 'Tool result', code: '{"booked":true}' },
      ],
      reply: { code: '{"role":"assistant","content":[{"type":"text","text":"Booked!"}]}', note: null },
      pathEnded: true,
      endedPaths: ['booked'],
      allPathsTaken: false,
      sentCount: 5,
      resendNote: 'Claude remembers nothing between sends.',
    };
    const afterAllPaths: TurnsScreen = {
      ...afterPathAEnded,
      allPathsTaken: true,
      endedPaths: ['booked', 'full'],
      sentCount: 3,
      reply: { code: '{"role":"assistant","content":[{"type":"text","text":"Other times?"}]}', note: 'Same program, same tools.' },
    };

    let step = 0;
    const { Host } = createGenericLabHarness<TurnsScreen, { cardId: string | null }>({
      kind: 'request_lab',
      form: 'turns',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'turns', actionCount: 0, lastSubmissionId: null, screen: initialTurns },
          labDraft: { cardId: null },
          completed: false,
        },
      },
      renderView: (context) => <TurnsView context={context} />,
      onLabAction: async (ctrl, req) => {
        step += 1;
        const nextScreen = step === 1 ? afterSend1 : step === 2 ? afterPathAEnded : afterAllPaths;
        const nextSnap = {
          revision: step + 1,
          state: {
            lab: { form: 'turns', actionCount: step, lastSubmissionId: req.submissionId, screen: nextScreen },
            labDraft: { cardId: null },
            completed: nextScreen.allPathsTaken,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: step + 1, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const pane = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
    configureScrollPane(pane, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 0 });

    // Send 1: cards sit below the fold (top 860, bottom 966), sendBtn at top 390 -> reveal MUST scroll pane down so cards are visible!
    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    // Set geometry of rendered Send 1 elements before flushing rAF
    setRect(doc.querySelector('[data-testid="lab-act-button"]'), 390, 430);
    const replyBox = doc.querySelector('[data-testid="lab-claude-replies"]')!;
    setRect(replyBox, 470, 680);
    setRect(replyBox.nextSibling as MiniElement, 692, 740);
    const cardsFieldset = doc.querySelector('fieldset')!;
    const cardsWrapper = cardsFieldset.parentElement!;
    setRect(cardsWrapper, 860, 966);
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // paneBottom = 56 + 733 = 789; cards bottom = 966 -> neededDown = 966 - 789 + 12 = 189
    expect(pane.scrollTop).toBeGreaterThanOrEqual(180);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('free');

    // Picking a card expands ProgramSendsBox and pushes cardsWrapper below fold -> rAF reveal scrolls pane down!
    pane.scrollTop = 189;
    const freeInput = doc.querySelector('[data-testid="lab-option-free"] input')!;
    await React.act(async () => {
      freeInput.checked = true;
      freeInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    setRect(cardsWrapper, 920, 1026);
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(pane.scrollTop).toBeGreaterThan(189);

    // Send 2 -> pathEnded=true, allPathsTaken=false
    fakeNow += 600;
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(doc.querySelector('legend')?.textContent).toBe('Try the other result from the first step');
    expect(doc.querySelector('[data-testid="lab-sent-line"]')?.textContent).toContain('5 messages sent');

    // Picking a Turn-1 card while pathEnded=true updates lab-sent-line to rewind wording (not stale "5 messages sent")
    const fullInput = doc.querySelector('[data-testid="lab-option-full"] input')!;
    await React.act(async () => {
      fullInput.checked = true;
      fullInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(doc.querySelector('[data-testid="lab-sent-line"]')?.textContent).toBe(
      'List rewound to 3 messages. Click Send to Claude to try this branch.'
    );

    // Send 3 -> pathEnded=true, allPathsTaken=true
    fakeNow += 600;
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(doc.querySelector('legend')?.textContent).toBe(
      'Try either result from the first step again'
    );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('(#13, #30, #122) SizeView wraps activeReply in space-y-3 and includes replyWhyRef in Send reveal', async () => {
    const baseSize: SizeScreen = {
      goal: 'Keep the request short',
      limitTokens: 200000,
      controls: [
        {
          type: 'options',
          id: 'guides',
          label: 'Guides',
          start: 'all',
          options: [{ id: 'all', label: 'All 12 guides' }],
        },
      ],
      parts: [{ id: 'rules', name: 'Rules', pieces: [{ text: '{}', tokens: 1500 }] }],
      reply: null,
    };
    const repliedSize: SizeScreen = {
      ...baseSize,
      reply: {
        code: '{"role":"assistant","content":[{"type":"text","text":"One tent."}]}',
        why: 'All twelve guides still filled about a fifth of the bar.',
        addedParts: [],
      },
    };

    const { Host } = createGenericLabHarness<
      SizeScreen,
      { settings: Record<string, string>; changed: boolean }
    >({
      kind: 'request_lab',
      form: 'size',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'size', actionCount: 0, lastSubmissionId: null, screen: baseSize },
          labDraft: { settings: { guides: 'all' }, changed: false },
          completed: false,
        },
      },
      renderView: (context) => <SizeView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'size', actionCount: 1, lastSubmissionId: req.submissionId, screen: repliedSize },
            labDraft: { settings: { guides: 'all' }, changed: false },
            completed: true,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const pane = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
    configureScrollPane(pane, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 0 });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });

    const replyBox = doc.querySelector('[data-testid="lab-claude-replies"]')!;
    const replyGroup = replyBox.parentElement!;
    expect(replyGroup.className).toContain('space-y-3');

    // Place Send at 460..500, replyBox at 512..780 (fits in pane), and replyWhy below fold at 792..845!
    setRect(doc.querySelector('[data-testid="lab-act-button"]'), 460, 500);
    setRect(replyBox, 512, 780);
    const replyWhyWrapper = replyBox.nextSibling as MiniElement;
    setRect(replyWhyWrapper, 792, 845);

    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // paneBottom = 789; replyWhy bottom = 845 -> reveal MUST scroll down by >= 60 px to show replyWhy!
    expect(pane.scrollTop).toBeGreaterThanOrEqual(60);
  });

  it('(#15, #26) ChangeAFactView omits caseRef from find-solved reveal so Next question fits on-screen, and includes fact groups on trick-to-free reveal', async () => {
    const findOpen: ChangeAFactScreen = {
      phase: 'find',
      task: 'Click the sentence that decides.',
      sentences: [
        { id: 'reader', text: 'A reader asks for books.' },
        { id: 'search', text: 'The search stopped early.' },
      ],
      clickedSentenceId: null,
      facts: null,
      answers: [{ id: 'retry', text: 'Retryable error' }],
      bestAnswerId: 'retry',
      pickedAnswerId: null,
      reply: null,
      solved: false,
      round: null,
      roundStart: null,
      summary: null,
    };
    const findSolved: ChangeAFactScreen = {
      ...findOpen,
      clickedSentenceId: 'search',
      reply: { tone: 'right', text: 'Good catch.' },
      solved: true,
    };
    const trickOpen: ChangeAFactScreen = {
      phase: 'trick',
      task: 'Which answer is best now?',
      sentences: [{ id: 'search', text: 'The search stopped early.' }],
      clickedSentenceId: null,
      facts: {
        search: { start: 'The search stopped early.', other: 'The search finished.', state: 'other' },
      },
      answers: [
        { id: 'retry', text: 'Retryable error' },
        { id: 'empty', text: 'Empty list' },
      ],
      bestAnswerId: 'empty',
      pickedAnswerId: null,
      reply: null,
      solved: false,
      round: 1,
      roundStart: { search: 'other' },
      summary: null,
    };
    const freeAfterTrick: ChangeAFactScreen = {
      ...trickOpen,
      phase: 'free',
      task: 'Now switch any fact you like.',
      pickedAnswerId: 'empty',
      reply: { tone: 'right', text: 'Still B.' },
      solved: true,
      summary: [{ answerId: 'empty', fits: 'Search finished.' }],
    };

    // Subcase 1: find-solved omits caseRef so Next question scrolls into view
    const h1 = createGenericLabHarness<ChangeAFactScreen, Record<string, never>>({
      kind: 'what_if_lab',
      form: 'change_a_fact',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'change_a_fact', actionCount: 0, lastSubmissionId: null, screen: findOpen },
          labDraft: {},
          completed: false,
        },
      },
      renderView: (context) => <ChangeAFactView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'change_a_fact', actionCount: 1, lastSubmissionId: req.submissionId, screen: findSolved },
            labDraft: {},
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<h1.Host />);
    });
    const pane1 = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
    configureScrollPane(pane1, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 0 });

    const searchInput = doc.querySelector('[data-testid="lab-card-search"] input')!;
    await React.act(async () => {
      searchInput.checked = true;
      searchInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    // Geometry from finding #26: caseRef top=60..320 (total with nextRef = 806 > 733), reply=340..440, nextRef=822..862!
    const caseEl = doc.querySelector('[role="radiogroup"][aria-label="Case sentences"]')!.parentElement!;
    setRect(caseEl, 60, 320);
    setRect(doc.querySelector('[data-testid="lab-feedback"]'), 340, 440);
    setRect(doc.querySelector('[data-testid="lab-next-button"]'), 822, 862);
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // Because caseRef is omitted, reply(340)..next(862) = 522px <= 733px, so pane scrolls down by 862 - 789 + 12 = 85px!
    expect(pane1.scrollTop).toBeGreaterThanOrEqual(80);
    expect(doc.activeElement.dataset.testid).toBe('lab-next-button');

    // Subcase 2: trick -> free includes fact groups in reveal so newly focused free-play fact radio scrolls into view
    const h2 = createGenericLabHarness<ChangeAFactScreen, Record<string, never>>({
      kind: 'what_if_lab',
      form: 'change_a_fact',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'change_a_fact', actionCount: 2, lastSubmissionId: 't1', screen: trickOpen },
          labDraft: {},
          completed: false,
        },
      },
      renderView: (context) => <ChangeAFactView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'change_a_fact', actionCount: 3, lastSubmissionId: req.submissionId, screen: freeAfterTrick },
            labDraft: {},
            completed: true,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });
    await React.act(async () => {
      root.render(<h2.Host />);
    });
    const pane2 = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
    configureScrollPane(pane2, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 300 });

    const answerInput = doc.querySelector('[data-testid="lab-card-answer-empty"] input')!;
    await React.act(async () => {
      answerInput.checked = true;
      answerInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    // Fact group is scrolled above paneTop (-80..-20), while reply (260..340) and bestAnswer (380..460) are in view
    const factGroup = doc.querySelector('[role="radiogroup"][aria-label^="Fact: "]')!;
    setRect(factGroup, -80, -20);
    setRect(doc.querySelector('[data-testid="lab-feedback"]'), 260, 340);
    setRect(doc.querySelector('[data-testid="lab-card-answer-empty"]'), 380, 460);
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // Reveal MUST scroll up to bring the newly focused factGroup on-screen!
    expect(pane2.scrollTop).toBeLessThan(200);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('search-other');
  });

  it('(#43, #61, #80) GuessAndRunView groups sections with space-y-3 and keeps Run reveal anchored to Run button when lastChangedEl is far above', async () => {
    const guessScreen: GuessAndRunScreen = {
      goal: 'Handle every reply',
      controls: [
        {
          type: 'options',
          id: 'rule',
          label: 'Rule',
          start: 'has_text',
          options: [
            { id: 'has_text', label: 'Has text' },
            { id: 'stop_reason', label: 'Look at stop_reason' },
          ],
        },
      ],
      guess: {
        label: 'Guess',
        options: [{ id: 'all', label: 'All' }],
      },
      rows: [{ id: 'r1', title: 'Row 1', detail: null }],
      run: null,
    };
    const afterRunScreen: GuessAndRunScreen = {
      ...guessScreen,
      run: {
        settings: { rule: 'stop_reason' },
        goalReached: true,
        guessed: 'All',
        line: 'All went right.',
        why: 'stop_reason tells you why Claude stopped.',
        note: null,
        rows: { r1: { right: true, text: 'Right.', changed: false } },
        number: 1,
      },
    };

    const { Host } = createGenericLabHarness<
      GuessAndRunScreen,
      { settings: Record<string, string>; guess: string | null }
    >({
      kind: 'what_if_lab',
      form: 'guess_and_run',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'guess_and_run', actionCount: 0, lastSubmissionId: null, screen: guessScreen },
          labDraft: { settings: { rule: 'has_text' }, guess: 'all' },
          completed: false,
        },
      },
      renderView: (context) => <GuessAndRunView context={context} />,
      onLabAction: async (ctrl, req) => {
        const nextSnap = {
          revision: 2,
          state: {
            lab: { form: 'guess_and_run', actionCount: 1, lastSubmissionId: req.submissionId, screen: afterRunScreen },
            labDraft: { settings: { rule: 'stop_reason' }, guess: null },
            completed: true,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // Grouping uses space-y-3
    const rowsEl = doc.querySelector('[data-testid="lab-rows"]')!;
    expect(rowsEl.parentElement?.className).toContain('space-y-3');

    const pane = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
    configureScrollPane(pane, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 320 });

    // Pick setting, then click Run while lastChangedEl is scrolled above the viewport (-120..-60)
    const stopReasonInput = doc.querySelector('[data-testid="lab-option-stop_reason"] input')!;
    await React.act(async () => {
      stopReasonInput.checked = true;
      stopReasonInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    const runBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    runBtn.focus();
    await React.act(async () => {
      runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });

    setRect(doc.querySelector('[data-testid="lab-option-stop_reason"]'), -120, -60);
    setRect(doc.querySelector('[data-testid="lab-act-button"]'), 180, 220);
    setRect(doc.querySelector('[data-testid="lab-result"] p'), 244, 270);
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // Because lastChangedEl is scrolled far above, Run must NOT jump scroll up and push results off-screen!
    expect(pane.scrollTop).toBe(320);
  });

  it('(#44, #66, #83) CodeBox followNewest snaps scrollTop onto a whole [data-code-row] top and BuildView anchors followTarget on next-message-open', async () => {
    const buildScreen: BuildScreen = {
      round: 0,
      goal: 'Send the next message',
      piecesLabel: 'What goes into the next message?',
      nextMessageName: 'The next message',
      messages: [
        { name: "Ana's message", code: '{\n  "role": "user",\n  "content": "Hi"\n}' },
        {
          name: "Claude's request",
          code: '{\n  "role": "assistant",\n  "content": [\n    { "type": "tool_use", "id": "call_1" }\n  ]\n}',
        },
      ],
      pieces: [
        { id: 'result_1', label: 'Tool result', code: '{ "type": "tool_result", "tool_use_id": "call_1" }' },
        { id: 'extra', label: 'Extra text', code: '{ "type": "text", "text": "Follow-up" }' },
      ],
      answer: null,
      finished: false,
    };

    const { Host } = createGenericLabHarness<BuildScreen, { pieces: string[] }>({
      kind: 'request_lab',
      form: 'build',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'build', actionCount: 0, lastSubmissionId: null, screen: buildScreen },
          labDraft: { pieces: ['result_1', 'extra'] },
          completed: false,
        },
      },
      renderView: (context) => <BuildView context={context} />,
      onLabAction: async () => ({ ok: true } as unknown as RpcResponse),
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // Verify row snapping directly on ProgramSendsBox when scrollHeight produces a non-row-aligned maxScrollTop
    const codeHost = doc.createElement('div');
    doc.body.appendChild(codeHost);
    const codeRoot = createRoot(codeHost as unknown as HTMLElement);
    const parts = [
      { id: 'p1', name: 'Message 1', code: Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') },
      { id: 'p2', name: 'Next message', code: '{\n  "content": [', followTarget: true },
      { id: 'p3', code: '    "item"' },
      { id: 'p4', code: '  ]\n}' },
    ];
    await React.act(async () => {
      codeRoot.render(<ProgramSendsBox parts={parts} followNewest />);
    });
    const body = codeHost.querySelector('[data-code-block="true"]')!;
    const rows = body.querySelectorAll('[data-code-row]');
    expect(rows.length).toBeGreaterThan(14);
    // Simulate body viewport height = 336, non-multiple scrollHeight = 460 (maxScrollTop = 124),
    // rows at 0, 24, 48, 72, 96, 120, 144, ... with next-message starting at row 11 (top = 264)
    body.clientHeight = 336;
    body.scrollHeight = 460;
    body.scrollTop = 0;
    setRect(body, 100, 436);
    rows.forEach((row, i) => setRect(row, 100 + i * 24, 100 + (i + 1) * 24));
    const p2El = codeHost.querySelector('[data-testid="lab-part-p2"]')!;
    setRect(p2El, 100 + 11 * 24, 100 + 14 * 24);

    // Re-render with changed code length to trigger followNewest effect
    await React.act(async () => {
      codeRoot.render(
        <ProgramSendsBox
          parts={[...parts.slice(0, 2), { id: 'p3', code: '    "item updated"' }, parts[3]]}
          followNewest
        />
      );
    });
    // maxScrollTop=124 falls 4px inside row 5 (120..144) -> MUST snap to whole row top 120 (not 124)!
    expect(body.scrollTop).toBe(120);

    await React.act(async () => {
      codeRoot.unmount();
    });
    doc.body.removeChild(codeHost);
  });
});
