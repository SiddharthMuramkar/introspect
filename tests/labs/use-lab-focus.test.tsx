import React, { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { ProgramSendsBox } from '@/components/a2ui/widgets/labs/boxes';
import { BuildView } from '@/components/a2ui/widgets/labs/BuildView';
import { ChangeAFactView } from '@/components/a2ui/widgets/labs/ChangeAFactView';
import { ActionCards, OptionCards, firstFocusableInput } from '@/components/a2ui/widgets/labs/controls';
import { GuessAndRunView } from '@/components/a2ui/widgets/labs/GuessAndRunView';
import {
  ASK_ABOUT_REPLY,
  AskAboutButton,
  LabActions,
  LabFrame,
  ResetButton,
} from '@/components/a2ui/widgets/labs/LabFrame';
import { OrderView } from '@/components/a2ui/widgets/labs/OrderView';
import { SizeView } from '@/components/a2ui/widgets/labs/SizeView';
import { TurnsView } from '@/components/a2ui/widgets/labs/TurnsView';
import { useLab } from '@/components/a2ui/widgets/labs/use-lab';
import type { BuildScreen } from '@/lib/labs/request-lab/build/types';
import type { OrderScreen } from '@/lib/labs/request-lab/order/types';
import type { SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import type { ChangeAFactScreen } from '@/lib/labs/what-if-lab/change-a-fact/types';
import type { GuessAndRunScreen } from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { PersistedSurfaceDTO, RpcResponse } from '@/lib/contracts';
import { applyNestedDraftPatch } from '@/lib/a2ui/draft-sync';
import {
  LESSON_NO_ANSWER_MESSAGE,
  LessonActionError,
  SIGNED_OUT_MESSAGE_FULL,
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
  private rafQueue: Array<{ id: number; cb: () => void }> = [];
  private nextRafId = 1;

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
    const id = this.nextRafId;
    this.nextRafId += 1;
    this.rafQueue.push({ id, cb: () => cb(performance.now()) });
    return id;
  }

  cancelAnimationFrame(id: number) {
    this.rafQueue = this.rafQueue.filter((entry) => entry.id !== id);
  }

  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);

  flushAnimationFrames() {
    while (this.rafQueue.length > 0) {
      const batch = this.rafQueue.splice(0, this.rafQueue.length);
      for (const entry of batch) entry.cb();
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
          [surfaceId]: applyNestedDraftPatch(prev[surfaceId] ?? {}, patch),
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
      self: g.self,
      document: g.document,
      HTMLElement: g.HTMLElement,
      Element: g.Element,
      Node: g.Node,
      Event: g.Event,
      MouseEvent: g.MouseEvent,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    };
    g.window = win;
    g.self = win;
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
    onDraftChange?: (surfaceId: string, patch: Record<string, unknown>) => void;
    onAskTutorAboutElement?: WidgetCallbacksValue['onAskTutorAboutElement'];
  }) {
    const stateKey = params.kind === 'request_lab' ? 'requestLab' : 'whatIfLab';
    const statePath = `/${stateKey}`;
    const dataModel = new DataModel({ [stateKey]: params.initial.state });
    const ctrlRef: {
      current: {
        setServerState: (next: typeof params.initial) => void;
        setSurfaceId: (id: string) => void;
        getDirtyOverlay: () => Record<string, Record<string, unknown>>;
      } | null;
    } = { current: null };

    function Host() {
      const [surfaceId, setSurfaceId] = useState(params.surfaceId ?? SURFACE_ID);
      const [surface, setSurface] = useState(params.initial);
      const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
        Record<string, Record<string, unknown>>
      >({});
      const overlayRef = useRef(dirtyDraftOverlay);
      overlayRef.current = dirtyDraftOverlay;

      ctrlRef.current = {
        setServerState: (next) => {
          setSurface(next);
          overlayRef.current = {};
          setDirtyDraftOverlay({});
        },
        setSurfaceId,
        getDirtyOverlay: () => overlayRef.current,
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
          params.onDraftChange?.(sid, patch);
          setDirtyDraftOverlay((prev) => {
            const next = {
              ...prev,
              [sid]: applyNestedDraftPatch(prev[sid] ?? {}, patch),
            };
            overlayRef.current = next;
            return next;
          });
        },
        onRunSimulation: () => {},
        onSubmitConceptCheck: () => {},
        onTriggerCheckpoint: () => {},
        isTutorStreaming: false,
        signInHref: '/sign-in?returnTo=%2Flessons%2Ftest',
        dirtyDraftOverlay,
        onClearSurfaceDraft: (sid) => {
          setDirtyDraftOverlay((prev) => {
            const next = { ...prev };
            delete next[sid];
            overlayRef.current = next;
            return next;
          });
        },
        onLabAction: (_sid, request) => params.onLabAction(ctrlRef.current!, request),
        onAskTutorAboutElement: params.onAskTutorAboutElement,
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

    return { Host, getCtrl: () => ctrlRef.current!, dataModel };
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

  it('(#6, #13, #25, #48-#50, #55-#56, #64, #75-#76) TurnsView reveals replyNote + cards on Send, reveals cards on card pick, and preserves screen.choicesLabel + sent-line on pathEnded', async () => {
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

    // Send 2 -> pathEnded=true, allPathsTaken=false (#6: legend stays content-driven, sent-line preserves count + resendNote)
    fakeNow += 600;
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(doc.querySelector('legend')?.textContent).toBe('What does the tool return?');
    expect(doc.querySelector('[data-testid="lab-sent-line"]')?.textContent).toBe(
      '5 messages sent. Claude remembers nothing between sends.'
    );

    // Picking a Turn-1 card while pathEnded=true keeps the #160 sent-count + resendNote line intact
    const fullInput = doc.querySelector('[data-testid="lab-option-full"] input')!;
    await React.act(async () => {
      fullInput.checked = true;
      fullInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(doc.querySelector('[data-testid="lab-sent-line"]')?.textContent).toBe(
      '5 messages sent. Claude remembers nothing between sends.'
    );

    // Send 3 -> pathEnded=true, allPathsTaken=true (#6: legend stays screen.choicesLabel)
    fakeNow += 600;
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(doc.querySelector('legend')?.textContent).toBe('What does the tool return?');
    expect(doc.querySelector('[data-testid="lab-sent-line"]')?.textContent).toBe(
      '3 messages sent. Claude remembers nothing between sends.'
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

  it('(#7, #12, #16, #43, #61, #71, #80) GuessAndRunView groups sections with space-y-3, reveals scrolled-above lastChangedEl when span fits, stays on Run when span exceeds maxSpan, and reveals rowsRef when it fits', async () => {
    let fakeNow = 10_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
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
      const makeAfterRun = (rule: string, num: number): GuessAndRunScreen => ({
        ...guessScreen,
        run: {
          settings: { rule },
          goalReached: true,
          guessed: num === 1 ? 'All' : null,
          line: 'All went right.',
          why: 'stop_reason tells you why Claude stopped.',
          note: null,
          rows: { r1: { right: true, text: 'Right.', changed: false } },
          number: num,
        },
      });

      let runCount = 0;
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
          runCount += 1;
          const draft = req.args.labDraft as { settings: Record<string, string> };
          const rule = draft.settings.rule ?? 'stop_reason';
          const nextSnap = {
            revision: runCount + 1,
            state: {
              lab: {
                form: 'guess_and_run',
                actionCount: runCount,
                lastSubmissionId: req.submissionId,
                screen: makeAfterRun(rule, runCount),
              },
              labDraft: { settings: { rule }, guess: null },
              completed: true,
            },
          };
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: runCount + 1, surface: nextSnap } as unknown as RpcResponse;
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

      // (a) lastChangedEl scrolled above viewTop (-120..-60) AND span (270 - -120 = 390 <= 709) fits:
      // Run MUST scroll up minimally so lastChangedEl and resultLineRef are both visible together.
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
      setRect(doc.querySelector('[data-testid="lab-result"]'), 232, 320);
      setRect(doc.querySelector('[data-testid="lab-result"] p'), 244, 270);
      setRect(doc.querySelector('[data-testid="lab-rows"]'), 332, 700);
      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });
      // neededUp = 56 - (-120) + 12 = 188 -> scrollTop = 320 - 188 = 132
      expect(pane.scrollTop).toBe(132);

      // (b) span > maxSpan (-300..-240 to 500 = 800 > 709):
      // Run stays anchored to runBtnRef and does NOT jump up and push resultLineRef off-screen!
      fakeNow += 600;
      pane.scrollTop = 520;
      const hasTextInput = doc.querySelector('[data-testid="lab-option-has_text"] input')!;
      await React.act(async () => {
        hasTextInput.checked = true;
        hasTextInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      await React.act(async () => {
        runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      setRect(doc.querySelector('[data-testid="lab-option-has_text"]'), -300, -240);
      setRect(doc.querySelector('[data-testid="lab-act-button"]'), 410, 450);
      setRect(doc.querySelector('[data-testid="lab-result"]'), 462, 540);
      setRect(doc.querySelector('[data-testid="lab-result"] p'), 474, 500);
      setRect(doc.querySelector('[data-testid="lab-rows"]'), 552, 720);
      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });
      expect(pane.scrollTop).toBe(520);

      // (c) rowsRef fits with revealAnchor inside maxSpan (860 - 260 = 600 <= 709) while rowsRef sits below fold:
      // Run scrolls down minimally so rowsRef is completely revealed alongside lastChangedEl!
      fakeNow += 600;
      pane.scrollTop = 0;
      await React.act(async () => {
        stopReasonInput.checked = true;
        stopReasonInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      await React.act(async () => {
        runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      setRect(doc.querySelector('[data-testid="lab-option-stop_reason"]'), 260, 320);
      setRect(doc.querySelector('[data-testid="lab-act-button"]'), 460, 500);
      setRect(doc.querySelector('[data-testid="lab-result"]'), 512, 600);
      setRect(doc.querySelector('[data-testid="lab-result"] p'), 524, 550);
      setRect(doc.querySelector('[data-testid="lab-rows"]'), 612, 860);
      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });
      // paneBottom = 789; rows bottom = 860 -> neededDown = 860 - 789 + 12 = 83
      expect(pane.scrollTop).toBeGreaterThanOrEqual(80);
    } finally {
      nowSpy.mockRestore();
    }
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

  it('(#4) SizeView and OrderView lost-reply recovery preserves newly edited drafts when cleanDraft upgrades changed/moved false -> true', async () => {
    let fakeNow = 20_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      // --- Part 1: SizeView (changed: false -> true) ---
      const baseSize: SizeScreen = {
        goal: 'Keep the request short',
        limitTokens: 200000,
        controls: [
          {
            type: 'options',
            id: 'guides',
            label: 'Guides',
            start: 'all',
            options: [
              { id: 'all', label: 'All 12 guides' },
              { id: 'one', label: 'One guide' },
            ],
          },
        ],
        parts: [{ id: 'rules', name: 'Rules', pieces: [{ text: '{}', tokens: 1500 }] }],
        sentSettings: null,
        reply: null,
      };
      const afterSizeSend1: SizeScreen = {
        ...baseSize,
        sentSettings: { guides: 'all' },
        reply: { code: '{"text":"Reply 1"}', why: 'All guides sent.', addedParts: [] },
      };
      const afterSizeSend2: SizeScreen = {
        ...baseSize,
        sentSettings: { guides: 'one' },
        reply: { code: '{"text":"Reply 2"}', why: 'One guide sent.', addedParts: [] },
      };

      const sizeSent: Array<{ labDraft: unknown; actionCount: number; submissionId: string }> = [];
      let firstSizeSubId = '';

      const sizeHarness = createGenericLabHarness<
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
          sizeSent.push({
            labDraft: req.args.labDraft,
            actionCount: Number(req.args.actionCount),
            submissionId: req.submissionId,
          });
          if (sizeSent.length === 1) {
            firstSizeSubId = req.submissionId;
            throw new LessonActionError('no_answer');
          }
          const nextSnap = {
            revision: 3,
            state: {
              lab: { form: 'size', actionCount: 2, lastSubmissionId: req.submissionId, screen: afterSizeSend2 },
              labDraft: { settings: { guides: 'one' }, changed: false },
              completed: true,
            },
          };
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: 3, surface: nextSnap } as unknown as RpcResponse;
        },
        onRefreshSurfaceState: async (ctrl) => {
          const snap = {
            revision: 2,
            state: {
              lab: { form: 'size', actionCount: 1, lastSubmissionId: firstSizeSubId, screen: afterSizeSend1 },
              labDraft: { settings: { guides: 'all' }, changed: false },
              completed: false,
            },
          };
          ctrl.setServerState(snap);
          return {
            surfaceId: SURFACE_ID,
            revision: 2,
            state: snap.state,
          } as unknown as PersistedSurfaceDTO;
        },
      });

      await React.act(async () => {
        root.render(<sizeHarness.Host />);
      });

      // Send 1 commits on server but reply is lost; client still sees reply === null.
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(sizeSent).toHaveLength(1);

      // Learner switches to "One guide" while local reply === null -> local draft has changed: false!
      const oneInput = doc.querySelector('[data-testid="lab-option-one"] input')!;
      await React.act(async () => {
        oneInput.checked = true;
        oneInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);

      // Must NOT swallow the edit: follow-up RPC runs with actionCount: 1 and upgraded changed: true!
      expect(sizeSent).toHaveLength(2);
      expect(sizeSent[1].actionCount).toBe(1);
      expect(sizeSent[1].labDraft).toEqual({ settings: { guides: 'one' }, changed: true });
      expect(sizeSent[1].submissionId).not.toBe(firstSizeSubId);

      // --- Part 2: OrderView (moved: false -> true) ---
      const baseOrder: OrderScreen = {
        goal: 'Put stable parts first',
        intro: 'Move the parts and send.',
        parts: [
          { id: 'rules', name: 'Rules', code: 'Be brief.', fixed: false },
          { id: 'tools', name: 'Tools', code: '{"tools":[]}', fixed: false },
        ],
        sends: 0,
        sentOrder: null,
        sentLine: null,
        reply: null,
        secondCodes: null,
        fromCache: null,
      };
      const afterOrderSend1: OrderScreen = {
        ...baseOrder,
        sends: 1,
        sentOrder: ['rules', 'tools'],
        sentLine: 'First request sent.',
        reply: { code: '{"text":"Order reply 1"}', why: 'First order.', closing: null },
      };
      const afterOrderSend2: OrderScreen = {
        ...baseOrder,
        sends: 1,
        sentOrder: ['tools', 'rules'],
        sentLine: 'First request sent.',
        reply: { code: '{"text":"Order reply 2"}', why: 'New order.', closing: null },
      };

      const orderSent: Array<{ labDraft: unknown; actionCount: number; submissionId: string }> = [];
      let firstOrderSubId = '';

      const orderHarness = createGenericLabHarness<
        OrderScreen,
        { order: string[]; moved: boolean }
      >({
        kind: 'request_lab',
        form: 'order',
        initial: {
          revision: 1,
          state: {
            lab: { form: 'order', actionCount: 0, lastSubmissionId: null, screen: baseOrder },
            labDraft: { order: ['rules', 'tools'], moved: false },
            completed: false,
          },
        },
        renderView: (context) => <OrderView context={context} />,
        onLabAction: async (ctrl, req) => {
          orderSent.push({
            labDraft: req.args.labDraft,
            actionCount: Number(req.args.actionCount),
            submissionId: req.submissionId,
          });
          if (orderSent.length === 1) {
            firstOrderSubId = req.submissionId;
            throw new LessonActionError('no_answer');
          }
          const nextSnap = {
            revision: 3,
            state: {
              lab: { form: 'order', actionCount: 2, lastSubmissionId: req.submissionId, screen: afterOrderSend2 },
              labDraft: { order: ['tools', 'rules'], moved: false },
              completed: false,
            },
          };
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: 3, surface: nextSnap } as unknown as RpcResponse;
        },
        onRefreshSurfaceState: async (ctrl) => {
          const snap = {
            revision: 2,
            state: {
              lab: { form: 'order', actionCount: 1, lastSubmissionId: firstOrderSubId, screen: afterOrderSend1 },
              labDraft: { order: ['rules', 'tools'], moved: false },
              completed: false,
            },
          };
          ctrl.setServerState(snap);
          return {
            surfaceId: SURFACE_ID,
            revision: 2,
            state: snap.state,
          } as unknown as PersistedSurfaceDTO;
        },
      });

      await React.act(async () => {
        root.render(<orderHarness.Host />);
      });

      // Send 1 commits on server but reply is lost; client still sees sends === 0.
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(orderSent).toHaveLength(1);

      // Learner moves Rules down while local sends === 0 -> local draft has moved: false!
      const moveDownBtn = doc.querySelector('[data-testid="lab-part-rules"] [data-testid="lab-move-down"]')!;
      await clickButton(moveDownBtn);
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);

      // Must NOT swallow the reorder: follow-up RPC runs with actionCount: 1 and upgraded moved: true!
      expect(orderSent).toHaveLength(2);
      expect(orderSent[1].actionCount).toBe(1);
      expect(orderSent[1].labDraft).toEqual({ order: ['tools', 'rules'], moved: true });
      expect(orderSent[1].submissionId).not.toBe(firstOrderSubId);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('(#5) re-stages cleaned draft against fresh base before follow-up RPC so follow-up failure preserves draft in DataModel, overlay, callback, and lostRef', async () => {
    let fakeNow = 30_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      const baseSize: SizeScreen = {
        goal: 'Keep the request short',
        limitTokens: 200000,
        controls: [
          {
            type: 'options',
            id: 'guides',
            label: 'Guides',
            start: 'all',
            options: [
              { id: 'all', label: 'All 12 guides' },
              { id: 'one', label: 'One guide' },
            ],
          },
        ],
        parts: [{ id: 'rules', name: 'Rules', pieces: [{ text: '{}', tokens: 1500 }] }],
        sentSettings: null,
        reply: null,
      };
      const afterSizeSend1: SizeScreen = {
        ...baseSize,
        sentSettings: { guides: 'all' },
        reply: { code: '{"text":"Reply 1"}', why: 'All guides sent.', addedParts: [] },
      };
      const afterSizeSend2: SizeScreen = {
        ...baseSize,
        sentSettings: { guides: 'one' },
        reply: { code: '{"text":"Reply 2"}', why: 'One guide sent.', addedParts: [] },
      };

      const events: string[] = [];
      const sent: Array<{ labDraft: unknown; actionCount: number; submissionId: string }> = [];
      let firstSubId = '';
      let failAttempt2 = true;

      const { Host, getCtrl, dataModel } = createGenericLabHarness<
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
        onDraftChange: (_sid, patch) => {
          events.push(`draft:${JSON.stringify(patch)}`);
        },
        onRefreshSurfaceState: async (ctrl) => {
          events.push('refresh');
          const snap = {
            revision: 2,
            state: {
              lab: { form: 'size', actionCount: 1, lastSubmissionId: firstSubId, screen: afterSizeSend1 },
              labDraft: { settings: { guides: 'all' }, changed: false },
              completed: false,
            },
          };
          // Mirrors ProductionLessonWorkspace hydrateFromSession -> dropSettledLabDraft clearing overlay.
          ctrl.setServerState(snap);
          return {
            surfaceId: SURFACE_ID,
            revision: 2,
            state: snap.state,
          } as unknown as PersistedSurfaceDTO;
        },
        onLabAction: async (ctrl, req) => {
          events.push(`rpc:${req.args.actionCount}:${JSON.stringify(req.args.labDraft)}`);
          sent.push({
            labDraft: req.args.labDraft,
            actionCount: Number(req.args.actionCount),
            submissionId: req.submissionId,
          });
          if (sent.length === 1) {
            firstSubId = req.submissionId;
            throw new LessonActionError('no_answer');
          }
          if (sent.length === 2 && failAttempt2) {
            // DataModel MUST already have the re-staged cleaned draft before follow-up RPC runs!
            expect(dataModel.get('/requestLab/labDraft')).toEqual({
              settings: { guides: 'one' },
              changed: true,
            });
            throw new LessonActionError('no_answer');
          }
          const nextSnap = {
            revision: 3,
            state: {
              lab: { form: 'size', actionCount: 2, lastSubmissionId: req.submissionId, screen: afterSizeSend2 },
              labDraft: { settings: { guides: 'one' }, changed: false },
              completed: true,
            },
          };
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: 3, surface: nextSnap } as unknown as RpcResponse;
        },
      });

      await React.act(async () => {
        root.render(<Host />);
      });

      // 1. Send 1 commits on server, reply is lost.
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(sent).toHaveLength(1);

      // 2. Learner edits draft to "One guide" and clicks Send -> refresh clears old overlay,
      //    useLab re-stages cleaned draft against freshCount=1, then follow-up RPC ALSO gets no_answer.
      const oneInput = doc.querySelector('[data-testid="lab-option-one"] input')!;
      await React.act(async () => {
        oneInput.checked = true;
        oneInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      events.length = 0;
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);

      expect(sent).toHaveLength(2);
      const secondSubId = sent[1].submissionId;
      // Order MUST be: refresh -> onDraftChange(cleaned) -> rpc(actionCount=1, cleaned)
      expect(events).toEqual([
        'refresh',
        'draft:{"labDraft":{"settings":{"guides":"one"},"changed":true}}',
        'rpc:1:{"settings":{"guides":"one"},"changed":true}',
      ]);
      // Overlay AND rendered UI MUST keep the edited draft after follow-up RPC failure!
      expect(getCtrl().getDirtyOverlay()[SURFACE_ID]).toEqual({
        labDraft: { settings: { guides: 'one' }, changed: true },
      });
      expect(doc.querySelector('[data-testid="lab-option-one"] input')?.checked).toBe(true);
      expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
        LESSON_NO_ANSWER_MESSAGE
      );

      // 3. Retry Send 3: lostRef MUST match the live cleaned draft + actionCount=1 so it reuses secondSubId!
      failAttempt2 = false;
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(sent).toHaveLength(3);
      expect(sent[2].submissionId).toBe(secondSubId);
      expect(sent[2].actionCount).toBe(1);
      expect(sent[2].labDraft).toEqual({ settings: { guides: 'one' }, changed: true });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('(#17) background 409 adopt-server resolving a lost-reply clears stale no_answer banner and moves focus off BODY', async () => {
    // --- Subcase 1: background refresh proves our lost submissionId committed ---
    let lostSubId = '';
    const h1 = createGenericLabHarness<TestScreen, TestDraft>({
      kind: 'request_lab',
      form: 'turns',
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
      renderView: (context) => <TestLabView context={context} />,
      onLabAction: async (_ctrl, req) => {
        lostSubId = req.submissionId;
        throw new LessonActionError('no_answer');
      },
    });

    await React.act(async () => {
      root.render(<h1.Host />);
    });

    const sendBtn1 = doc.querySelector('[data-testid="lab-act-button"]')!;
    await clickButton(sendBtn1);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LESSON_NO_ANSWER_MESSAGE
    );
    expect(doc.activeElement).toBe(sendBtn1);

    // Background 409 adopt-server delivers the committed reply; Send becomes disabled (cardId=null), dropping focus to BODY.
    await React.act(async () => {
      h1.getCtrl().setServerState({
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: lostSubId,
            screen: {
              goal: 'Book a slot',
              reply: 'Checking calendar',
              cards: [{ id: 'two_left', label: '10:30 is free' }],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      });
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });

    expect(doc.querySelector('[data-testid="lab-error"]')).toBeNull();
    expect(sendBtn1.disabled).toBe(true);
    expect(doc.activeElement.tagName).toBe('INPUT');
    expect(doc.activeElement.value).toBe('two_left');
    expect(doc.querySelector('[data-testid="lab-announcement"]')?.textContent).toContain(
      'Checking calendar'
    );

    // --- Subcase 2: background refresh advances actionCount with ANOTHER tab's submissionId ---
    const h2 = createGenericLabHarness<TestScreen, TestDraft>({
      kind: 'request_lab',
      form: 'turns',
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: 'prev_sub',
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
      renderView: (context) => <TestLabView context={context} />,
      onLabAction: async () => {
        throw new LessonActionError('no_answer');
      },
    });

    await React.act(async () => {
      root.render(<h2.Host />);
    });

    const sendBtn2 = doc.querySelector('[data-testid="lab-act-button"]')!;
    await clickButton(sendBtn2);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LESSON_NO_ANSWER_MESSAGE
    );
    expect(doc.activeElement).toBe(sendBtn2);

    // Another tab advanced actionCount to 2 and changed available cards, disabling Send (dropping focus to BODY).
    await React.act(async () => {
      h2.getCtrl().setServerState({
        revision: 3,
        state: {
          lab: {
            form: 'turns',
            actionCount: 2,
            lastSubmissionId: 'other_tab_sub',
            screen: {
              goal: 'Book a slot',
              reply: 'Ask to book',
              cards: [{ id: 'signed_up', label: 'Booked for 10:30' }],
            },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      });
    });
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });

    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LAB_CHANGED_ELSEWHERE_MESSAGE
    );
    expect(sendBtn2.disabled).toBe(true);
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();
  });

  it('(#93) SizeView includes sizeLineRef in Send reveal when token bar and reply fit together inside maxSpan', async () => {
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
        why: 'One guide kept the bar small.',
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
    configureScrollPane(pane, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 200 });

    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    sendBtn.focus();
    await React.act(async () => {
      sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });

    const sizeLine = doc.querySelector('[data-testid="lab-size-line"]')!;
    const replyBox = doc.querySelector('[data-testid="lab-claude-replies"]')!;
    const replyWhyWrapper = replyBox.nextSibling as MiniElement;
    // sizeLine scrolled above paneTop (-40..-10), replyWhy ends at 590 -> span = 630 <= 709!
    setRect(sizeLine, -40, -10);
    setRect(doc.querySelector('[data-testid="lab-act-button"]'), 300, 340);
    setRect(replyBox, 352, 540);
    setRect(replyWhyWrapper, 552, 590);

    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    // neededUp = 56 - (-40) + 12 = 108 -> scrollTop = 200 - 108 = 92 so token bar & reply are both visible!
    expect(pane.scrollTop).toBe(92);
  });

  it('(R3-1) editing a lab while a reload-restored conflict banner is open still reverts cleanly on Use the other version', async () => {
    const serverSnapshot: SurfaceSnapshot = {
      revision: 2,
      state: {
        lab: {
          form: 'turns',
          actionCount: 1,
          lastSubmissionId: 's1',
          screen: {
            goal: 'Book a slot',
            reply: 'Checking calendar',
            cards: [
              { id: 'two_left', label: '10:30 is free' },
              { id: 'none_left', label: 'Friday is full' },
              { id: 'three_left', label: '14:00 is free' },
            ],
          },
        },
        labDraft: { cardId: 'two_left' },
        completed: false,
      },
    };

    const { Host, getCtrl } = createHarness({
      initial: serverSnapshot,
      // Reload-restored conflict: surface is already serverSnapshot, overlay holds local divergent draft.
      initialOverlay: { [SURFACE_ID]: { labDraft: { cardId: 'none_left' } } },
      onLabAction: async () => {
        throw new Error('Unexpected RPC');
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const twoInput = doc.querySelector('[data-testid="lab-option-two_left"] input')!;
    const noneInput = doc.querySelector('[data-testid="lab-option-none_left"] input')!;
    const threeInput = doc.querySelector('[data-testid="lab-option-three_left"] input')!;
    expect(noneInput.checked).toBe(true);
    expect(twoInput.checked).toBe(false);

    // Edit lab while the conflict banner is open (calls setDraft with a new cardId).
    await React.act(async () => {
      threeInput.checked = true;
      threeInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(doc.querySelector('[data-testid="lab-option-three_left"] input')?.checked).toBe(true);

    // Click "Use the other version": clears overlay while keeping the exact same serverSnapshot ref
    // (simulating A2uiSurfaceHost skipping updateDataModel when ref is unchanged).
    await React.act(async () => {
      getCtrl().setServerSurfaceAndClearOverlay(serverSnapshot);
    });

    // Because setDraft did not mutate DataModel in place, the lab MUST revert to server's "two_left".
    expect(doc.querySelector('[data-testid="lab-option-two_left"] input')?.checked).toBe(true);
    expect(doc.querySelector('[data-testid="lab-option-none_left"] input')?.checked).toBe(false);
    expect(doc.querySelector('[data-testid="lab-option-three_left"] input')?.checked).toBe(false);
  });

  it('(R3-2) lost-reply recovery on a finished BuildView does not stage a draft or send a doomed HTTP 400 RPC', async () => {
    let fakeNow = 40_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      const round2Open: BuildScreen = {
        goal: 'Send both tool results',
        messages: [{ name: 'Request', code: '{"role":"user","content":"Hi"}' }],
        round: 1,
        piecesLabel: 'What goes into the next message?',
        nextMessageName: 'Your next message',
        pieces: [
          { id: 'r1', label: 'Result 1', code: '{"type":"tool_result","tool_use_id":"c1"}' },
          { id: 'r2', label: 'Result 2', code: '{"type":"tool_result","tool_use_id":"c2"}' },
        ],
        answer: null,
        finished: false,
      };
      const round2Finished: BuildScreen = {
        ...round2Open,
        answer: {
          type: 'done',
          code: '{"role":"assistant","content":[{"type":"text","text":"All set."}]}',
          why: 'Both results sent together.',
          sentLabels: ['Result 1', 'Result 2'],
        },
        finished: true,
      };

      let firstSubId = '';
      let rpcCount = 0;
      const draftEvents: string[] = [];

      const { Host, getCtrl } = createGenericLabHarness<BuildScreen, { pieces: string[] }>({
        kind: 'request_lab',
        form: 'build',
        initial: {
          revision: 1,
          state: {
            lab: { form: 'build', actionCount: 1, lastSubmissionId: 'r1_sub', screen: round2Open },
            labDraft: { pieces: ['r1', 'r2'] },
            completed: false,
          },
        },
        renderView: (context) => <BuildView context={context} />,
        onDraftChange: (_sid, patch) => {
          draftEvents.push(JSON.stringify(patch));
        },
        onLabAction: async (_ctrl, req) => {
          rpcCount += 1;
          if (rpcCount === 1) {
            firstSubId = req.submissionId;
            throw new LessonActionError('no_answer');
          }
          throw new Error('Must NOT send doomed 400 follow-up RPC on finished BuildView');
        },
        onRefreshSurfaceState: async (ctrl) => {
          const snap = {
            revision: 2,
            state: {
              lab: {
                form: 'build',
                actionCount: 2,
                lastSubmissionId: firstSubId,
                screen: round2Finished,
              },
              labDraft: { pieces: ['r1', 'r2'] },
              completed: true,
            },
          };
          ctrl.setServerState(snap);
          return { surfaceId: SURFACE_ID, revision: 2, state: snap.state } as unknown as PersistedSurfaceDTO;
        },
      });

      await React.act(async () => {
        root.render(<Host />);
      });

      // 1. Send commits Round 2 done on server, reply is lost.
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(rpcCount).toBe(1);

      // 2. Learner toggles off r2 while local screen still looks unfinished, then presses Send.
      const r2Checkbox = doc.querySelector('[data-testid="lab-option-r2"] input')!;
      await React.act(async () => {
        r2Checkbox.checked = false;
        r2Checkbox.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      draftEvents.length = 0;
      fakeNow += 600;
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);

      // Must recover finished state cleanly: NO 2nd RPC, NO onDraftChange re-staging, overlay cleared!
      expect(rpcCount).toBe(1);
      expect(draftEvents).toEqual([]);
      expect(getCtrl().getDirtyOverlay()[SURFACE_ID]).toBeUndefined();
      expect(doc.querySelector('[data-testid="lab-error"]')).toBeNull();
      expect(doc.querySelector('[data-testid="lab-option-r1"] input')?.disabled).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('(R3-3) background lostRef recovery never steals focus from outside the lab or scrolls the lesson pane, and surfaces LAB_CHANGED_ELSEWHERE_MESSAGE on other-tab advance', async () => {
    const tutorComposer = doc.createElement('textarea');
    tutorComposer.setAttribute('data-testid', 'tutor-composer');
    doc.body.appendChild(tutorComposer);

    try {
      // Subcase A: own lost submission arrives while learner is typing in the Tutor composer
      let lostSubId = '';
      const h1 = createGenericLabHarness<TestScreen, TestDraft>({
        kind: 'request_lab',
        form: 'turns',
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
        renderView: (context) => <TestLabView context={context} />,
        onLabAction: async (_ctrl, req) => {
          lostSubId = req.submissionId;
          throw new LessonActionError('no_answer');
        },
      });

      await React.act(async () => {
        root.render(<h1.Host />);
      });
      const pane1 = doc.querySelector('[data-testid="lesson-teaching-pane"]')!;
      configureScrollPane(pane1, { top: 56, height: 733, scrollHeight: 2000, scrollTop: 320 });

      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      tutorComposer.focus();
      expect(doc.activeElement).toBe(tutorComposer);

      await React.act(async () => {
        h1.getCtrl().setServerState({
          revision: 2,
          state: {
            lab: {
              form: 'turns',
              actionCount: 1,
              lastSubmissionId: lostSubId,
              screen: {
                goal: 'Book a slot',
                reply: 'Checking calendar',
                cards: [{ id: 'two_left', label: '10:30 is free' }],
              },
            },
            labDraft: { cardId: null },
            completed: false,
          },
        });
      });
      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });

      expect(doc.activeElement).toBe(tutorComposer);
      expect(pane1.scrollTop).toBe(320);
      expect(doc.querySelector('[data-testid="lab-error"]')).toBeNull();

      // Subcase B: another tab advances actionCount while learner is in the Tutor composer
      const h2 = createGenericLabHarness<TestScreen, TestDraft>({
        kind: 'request_lab',
        form: 'turns',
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
        renderView: (context) => <TestLabView context={context} />,
        onLabAction: async () => {
          throw new LessonActionError('no_answer');
        },
      });

      await React.act(async () => {
        root.render(<h2.Host />);
      });
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      tutorComposer.focus();
      expect(doc.activeElement).toBe(tutorComposer);

      await React.act(async () => {
        h2.getCtrl().setServerState({
          revision: 2,
          state: {
            lab: {
              form: 'turns',
              actionCount: 1,
              lastSubmissionId: 'other_tab_sub',
              screen: {
                goal: 'Book a slot',
                reply: 'Other tab reply',
                cards: [{ id: 'two_left', label: '10:30 is free' }],
              },
            },
            labDraft: { cardId: null },
            completed: false,
          },
        });
      });
      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });

      expect(doc.activeElement).toBe(tutorComposer);
      expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
        LAB_CHANGED_ELSEWHERE_MESSAGE
      );
    } finally {
      doc.body.removeChild(tutorComposer);
    }
  });

  it('(R3-4 & R3-5) HTTP 409 awaits refresh before showing newest-version claim, surfaces network/401 refresh errors, skips duplicate GET on surface_stale_conflict, and guards unmount', async () => {
    let refreshMode: 'network' | 'signed_out' | 'pending' = 'network';
    let refreshCalls = 0;
    let resolvePendingRefresh!: (dto: PersistedSurfaceDTO | null) => void;
    let nextError: LessonActionError = new LessonActionError(
      'server_error',
      LAB_CHANGED_ELSEWHERE_MESSAGE,
      409
    );

    const { Host } = createGenericLabHarness<TestScreen, TestDraft>({
      kind: 'request_lab',
      form: 'turns',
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
      renderView: (context) => <TestLabView context={context} />,
      onLabAction: async () => {
        throw nextError;
      },
      onRefreshSurfaceState: async () => {
        refreshCalls += 1;
        if (refreshMode === 'network') {
          throw new LessonActionError('no_answer');
        }
        if (refreshMode === 'signed_out') {
          throw new LessonActionError('signed_out', undefined, 401);
        }
        return new Promise<PersistedSurfaceDTO | null>((resolve) => {
          resolvePendingRefresh = resolve;
        });
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    // 1. 409 refresh network error -> shows LESSON_NO_ANSWER_MESSAGE, NOT "newest version"
    refreshMode = 'network';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(refreshCalls).toBe(1);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LESSON_NO_ANSWER_MESSAGE
    );
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).not.toContain(
      'newest version'
    );

    // 2. 409 refresh 401 -> shows signed_out prompt with Sign in link
    refreshMode = 'signed_out';
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(refreshCalls).toBe(2);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toContain('signed out');
    expect(doc.querySelector('[data-testid="lab-error"] a')?.textContent).toBe('Sign in');
    expect(SIGNED_OUT_MESSAGE_FULL).toContain('Sign in');

    // 3. surface_stale_conflict 409 -> does NOT call onRefreshSurfaceState a second time
    nextError = new LessonActionError(
      'server_error',
      "This activity was just updated. Here's the latest version.",
      409,
      'surface_stale_conflict'
    );
    await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
    expect(refreshCalls).toBe(2);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toContain('latest version');

    // 4. Unmounting while 409 refresh is pending ignores the late resolution cleanly
    nextError = new LessonActionError('server_error', LAB_CHANGED_ELSEWHERE_MESSAGE, 409);
    refreshMode = 'pending';
    await React.act(async () => {
      const btn = doc.querySelector('[data-testid="lab-act-button"]')!;
      btn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      await nextTick();
    });
    expect(refreshCalls).toBe(3);
    // Error must NOT be set yet while refresh is still in flight
    expect(doc.querySelector('[data-testid="lab-error"]')).toBeNull();

    await React.act(async () => {
      root.unmount();
    });
    await React.act(async () => {
      resolvePendingRefresh(null);
      await nextTick();
    });
    // Re-create root for afterEach cleanup
    root = createRoot(container as unknown as HTMLElement);
  });

  it('(R3-7) setDraft clears lastPressRef so a Run/Send click within 500 ms after editing is never dropped, and ignores edits while busy', async () => {
    let fakeNow = 50_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      const draftCalls: unknown[] = [];
      const rpcCalls: unknown[] = [];
      let resolvePendingRpc: (() => void) | null = null;
      let holdSecondRpc = false;

      const baseSize: SizeScreen = {
        goal: 'Keep the request short',
        limitTokens: 200000,
        controls: [
          {
            type: 'options',
            id: 'guides',
            label: 'Guides',
            start: 'all',
            options: [
              { id: 'all', label: 'All 12 guides' },
              { id: 'one', label: 'One guide' },
            ],
          },
        ],
        parts: [{ id: 'rules', name: 'Rules', pieces: [{ text: '{}', tokens: 1500 }] }],
        sentSettings: null,
        reply: null,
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
        onDraftChange: (_sid, patch) => {
          draftCalls.push(patch);
        },
        onLabAction: async (ctrl, req) => {
          rpcCalls.push(req.args);
          if (holdSecondRpc) {
            await new Promise<void>((resolve) => {
              resolvePendingRpc = resolve;
            });
          }
          const nextSnap = {
            revision: rpcCalls.length + 1,
            state: {
              lab: {
                form: 'size',
                actionCount: rpcCalls.length,
                lastSubmissionId: req.submissionId,
                screen: {
                  ...baseSize,
                  sentSettings: (req.args.labDraft as { settings: Record<string, string> }).settings,
                  reply: { code: '{"text":"Ok"}', why: 'Done.', addedParts: [] },
                },
              },
              labDraft: {
                settings: (req.args.labDraft as { settings: Record<string, string> }).settings,
                changed: false,
              },
              completed: false,
            },
          };
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: nextSnap.revision, surface: nextSnap } as unknown as RpcResponse;
        },
      });

      await React.act(async () => {
        root.render(<Host />);
      });

      // 1. Send 1 at t=50000
      await clickButton(doc.querySelector('[data-testid="lab-act-button"]')!);
      expect(rpcCalls).toHaveLength(1);

      // 2. Within 100 ms (< 500 ms cooldown), learner edits control and immediately clicks Send!
      fakeNow += 100;
      const oneInput = doc.querySelector('[data-testid="lab-option-one"] input')!;
      await React.act(async () => {
        oneInput.checked = true;
        oneInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      expect(draftCalls).toHaveLength(1);

      holdSecondRpc = true;
      fakeNow += 50; // Still only 150 ms after Send 1!
      await React.act(async () => {
        const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
        sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await nextTick();
      });
      expect(rpcCalls).toHaveLength(2);

      // 3. While Send 2 is in flight (busyRef.current === true), a programmatic/queued edit is ignored
      const draftCallsBeforeBusyEdit = draftCalls.length;
      const allInput = doc.querySelector('[data-testid="lab-option-all"] input')!;
      await React.act(async () => {
        allInput.checked = true;
        allInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      expect(draftCalls).toHaveLength(draftCallsBeforeBusyEdit);

      await React.act(async () => {
        resolvePendingRpc?.();
        await nextTick();
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('(R3-8) background draft PATCH 409 dropping a settled lab draft shows LAB_CHANGED_ELSEWHERE_MESSAGE and restores focus off BODY without stealing external focus', async () => {
    // Subcase A: BuildView finished in another tab disables focused checkbox -> focus restores inside lab
    const round2Open: BuildScreen = {
      goal: 'Send both tool results',
      messages: [{ name: 'Request', code: '{"role":"user","content":"Hi"}' }],
      round: 1,
      piecesLabel: 'What goes into the next message?',
      nextMessageName: 'Your next message',
      pieces: [
        { id: 'r1', label: 'Result 1', code: '{"type":"tool_result","tool_use_id":"c1"}' },
        { id: 'r2', label: 'Result 2', code: '{"type":"tool_result","tool_use_id":"c2"}' },
      ],
      answer: null,
      finished: false,
    };
    const round2Finished: BuildScreen = {
      ...round2Open,
      answer: {
        type: 'done',
        code: '{"role":"assistant","content":[{"type":"text","text":"All set."}]}',
        why: 'Both results sent together.',
        sentLabels: ['Result 1', 'Result 2'],
      },
      finished: true,
    };

    const buildHarness = createGenericLabHarness<BuildScreen, { pieces: string[] }>({
      kind: 'request_lab',
      form: 'build',
      initial: {
        revision: 1,
        state: {
          lab: { form: 'build', actionCount: 1, lastSubmissionId: 'r1_sub', screen: round2Open },
          labDraft: { pieces: [] },
          completed: false,
        },
      },
      renderView: (context) => <BuildView context={context} />,
      onLabAction: async () => {
        throw new Error('Unexpected RPC');
      },
    });

    await React.act(async () => {
      root.render(<buildHarness.Host />);
    });

    const r1Checkbox = doc.querySelector('[data-testid="lab-option-r1"] input')!;
    r1Checkbox.focus();
    await React.act(async () => {
      r1Checkbox.checked = true;
      r1Checkbox.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(doc.activeElement).toBe(r1Checkbox);

    // Background draft PATCH 409 delivers another tab's finished BuildView (actionCount 1 -> 2)
    // and clears dirtyDraftOverlay in the same React batch (dropSettledLabDraft).
    await React.act(async () => {
      buildHarness.getCtrl().setServerState({
        revision: 2,
        state: {
          lab: {
            form: 'build',
            actionCount: 2,
            lastSubmissionId: 'other_tab_done',
            screen: round2Finished,
          },
          labDraft: { pieces: ['r1', 'r2'] },
          completed: true,
        },
      });
    });

    expect(r1Checkbox.disabled).toBe(true);
    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LAB_CHANGED_ELSEWHERE_MESSAGE
    );
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();

    // Subcase B: TurnsView reset in another tab unmounts focused radio card -> focus restores inside lab,
    // unless focus was already outside the lab (e.g. Tutor composer).
    const turnsHarness = createGenericLabHarness<TestScreen, TestDraft>({
      kind: 'request_lab',
      form: 'turns',
      initial: {
        revision: 2,
        state: {
          lab: {
            form: 'turns',
            actionCount: 1,
            lastSubmissionId: 't1',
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
      renderView: (context) => <TestLabView context={context} />,
      onLabAction: async () => {
        throw new Error('Unexpected RPC');
      },
    });

    await React.act(async () => {
      root.render(<turnsHarness.Host />);
    });

    const cardInput = doc.querySelector('[data-testid="lab-option-two_left"] input')!;
    cardInput.focus();
    await React.act(async () => {
      cardInput.checked = true;
      cardInput.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(doc.activeElement).toBe(cardInput);

    // Another tab clicked Reset -> actionCount 1 -> 2, cards unmounted
    await React.act(async () => {
      turnsHarness.getCtrl().setServerState({
        revision: 3,
        state: {
          lab: {
            form: 'turns',
            actionCount: 2,
            lastSubmissionId: 'other_tab_reset',
            screen: { goal: 'Book a slot', reply: null, cards: [] },
          },
          labDraft: { cardId: null },
          completed: false,
        },
      });
    });

    expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
      LAB_CHANGED_ELSEWHERE_MESSAGE
    );
    expect(doc.activeElement.tagName).not.toBe('BODY');
    expect(doc.activeElement.disabled).toBe(false);
    expect(doc.activeElement.closest('[data-testid="request-lab-widget"]')).not.toBeNull();

    // Subcase C: focus is outside the lab (in Tutor composer) when another tab advances actionCount ->
    // still shows LAB_CHANGED_ELSEWHERE_MESSAGE, MUST NOT steal focus from Tutor composer.
    const tutorComposer = doc.createElement('textarea');
    doc.body.appendChild(tutorComposer);
    try {
      const turnsHarness2 = createGenericLabHarness<TestScreen, TestDraft>({
        kind: 'request_lab',
        form: 'turns',
        initial: {
          revision: 2,
          state: {
            lab: {
              form: 'turns',
              actionCount: 1,
              lastSubmissionId: 't1',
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
        renderView: (context) => <TestLabView context={context} />,
        onLabAction: async () => {
          throw new Error('Unexpected RPC');
        },
      });

      await React.act(async () => {
        root.render(<turnsHarness2.Host />);
      });

      const cardInput2 = doc.querySelector('[data-testid="lab-option-two_left"] input')!;
      await React.act(async () => {
        cardInput2.checked = true;
        cardInput2.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      tutorComposer.focus();
      expect(doc.activeElement).toBe(tutorComposer);

      await React.act(async () => {
        turnsHarness2.getCtrl().setServerState({
          revision: 3,
          state: {
            lab: {
              form: 'turns',
              actionCount: 2,
              lastSubmissionId: 'other_tab_reset_2',
              screen: { goal: 'Book a slot', reply: null, cards: [] },
            },
            labDraft: { cardId: null },
            completed: false,
          },
        });
      });

      expect(doc.querySelector('[data-testid="lab-error"]')?.textContent).toBe(
        LAB_CHANGED_ELSEWHERE_MESSAGE
      );
      expect(doc.activeElement).toBe(tutorComposer);
    } finally {
      doc.body.removeChild(tutorComposer);
    }
  });

  it('(R3-9) unmounting useLab cancels pending post-action rAF so detached elements never scroll or move focus', async () => {
    const cancelSpy = vi.spyOn(doc.defaultView, 'cancelAnimationFrame');
    const tutorComposer = doc.createElement('textarea');
    doc.body.appendChild(tutorComposer);
    try {
      const { Host } = createGenericLabHarness<TestScreen, TestDraft>({
        kind: 'request_lab',
        form: 'turns',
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
        renderView: (context) => <TestLabView context={context} />,
        onLabAction: async (ctrl, req) => {
          const nextSnap = {
            revision: 2,
            state: {
              lab: {
                form: 'turns',
                actionCount: 1,
                lastSubmissionId: req.submissionId,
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
          ctrl.setServerState(nextSnap);
          return { ok: true, revision: 2, surface: nextSnap } as unknown as RpcResponse;
        },
      });

      await React.act(async () => {
        root.render(<Host />);
      });

      // Trigger Send (queues rAF in doneRef effect) WITHOUT flushing rAF yet
      await React.act(async () => {
        const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
        sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await nextTick();
      });

      tutorComposer.focus();
      expect(doc.activeElement).toBe(tutorComposer);

      // Unmount before rAF fires -> must cancel the queued rAF!
      await React.act(async () => {
        root.unmount();
      });
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      await React.act(async () => {
        doc.defaultView.flushAnimationFrames();
      });
      expect(doc.activeElement).toBe(tutorComposer);

      root = createRoot(container as unknown as HTMLElement);
    } finally {
      cancelSpy.mockRestore();
      doc.body.removeChild(tutorComposer);
    }
  });

  it('restores post-action focus synchronously before rAF so immediate Tab to Reset never races (#171)', async () => {
    const initialScreen: GuessAndRunScreen = {
      goal: 'Handle all four replies',
      controls: [
        {
          type: 'options',
          id: 'rule',
          label: 'Stop rule',
          options: [
            { id: 'text', label: 'Stop on any text' },
            { id: 'stop_reason', label: 'Check stop_reason' },
          ],
          start: 'text',
        },
      ],
      guess: {
        label: 'How many go right?',
        options: [
          { id: 'all', label: 'All' },
          { id: 'none', label: 'None' },
        ],
      },
      rows: [{ id: 'r1', title: 'Reply 1', detail: null }],
      run: null,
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
          lab: {
            form: 'guess_and_run',
            actionCount: 0,
            lastSubmissionId: null,
            screen: initialScreen,
          },
          labDraft: { settings: { rule: 'text' }, guess: 'all' },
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
              actionCount: 1,
              lastSubmissionId: req.submissionId,
              screen: {
                ...initialScreen,
                run: {
                  settings: { rule: 'text' },
                  goalReached: true,
                  guessed: 'All',
                  line: '1 of 1 went right.',
                  why: 'All handled.',
                  note: null,
                  rows: {
                    r1: { right: true, text: 'Handled', changed: false },
                  },
                  number: 1,
                },
              },
            },
            labDraft: { settings: { rule: 'text' }, guess: null },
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

    const runBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    const resetBtn = doc.querySelector('[data-testid="lab-reset-button"]')!;
    runBtn.focus();
    expect(doc.activeElement).toBe(runBtn);

    // Keyboard activation (detail: 0) completes RPC without flushing rAF yet
    await React.act(async () => {
      runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
      await nextTick();
    });

    // Focus must already be back on Run synchronously (never stuck on BODY waiting for rAF)
    expect(doc.activeElement).toBe(runBtn);

    // User immediately Tabs to Reset before rAF fires
    resetBtn.focus();
    expect(doc.activeElement).toBe(resetBtn);

    // Pending reveal rAF fires afterwards and must NOT yank focus back to Run
    await React.act(async () => {
      doc.defaultView.flushAnimationFrames();
    });
    expect(doc.activeElement).toBe(resetBtn);
  });

  it('keeps data-lab-busy="true" until A2uiSurfaceHost commits the new DataModel and lab-announcement updates', async () => {
    const initialScreen: GuessAndRunScreen = {
      goal: 'Handle all rows',
      controls: [
        {
          id: 'rule',
          type: 'options',
          label: 'When to stop',
          start: 'done',
          options: [
            { id: 'done', label: 'Wait until done' },
            { id: 'text', label: 'Stop on text' },
          ],
        },
      ],
      guess: {
        label: 'What do you expect?',
        options: [
          { id: 'all', label: 'All 4' },
          { id: 'none', label: 'None' },
        ],
      },
      rows: [{ id: 'r1', title: 'Reply 1', detail: null }],
      run: null,
    };

    let deferredCommit: (() => void) | null = null;
    let actionNum = 0;

    const { Host } = createGenericLabHarness<
      GuessAndRunScreen,
      { settings: Record<string, string>; guess: string | null }
    >({
      kind: 'what_if_lab',
      form: 'guess_and_run',
      initial: {
        revision: 1,
        state: {
          lab: {
            form: 'guess_and_run',
            actionCount: 0,
            lastSubmissionId: null,
            screen: initialScreen,
          },
          labDraft: { settings: { rule: 'text' }, guess: 'all' },
          completed: false,
        },
      },
      renderView: (context) => <GuessAndRunView context={context} />,
      onLabAction: async (ctrl, req) => {
        actionNum += 1;
        const guessed = actionNum === 1 ? 'All 4' : null;
        const nextSnap = {
          revision: actionNum + 1,
          state: {
            lab: {
              form: 'guess_and_run',
              actionCount: actionNum,
              lastSubmissionId: req.submissionId,
              screen: {
                ...initialScreen,
                run: {
                  settings: { rule: 'text' },
                  goalReached: false,
                  guessed,
                  line: 'It handled 1 of 4.',
                  why: 'Stopping early quits.',
                  note: null,
                  rows: {
                    r1: { right: false, text: 'Stopped', changed: false },
                  },
                  number: actionNum,
                },
              },
            },
            labDraft: { settings: { rule: 'text' }, guess: null },
            completed: false,
          },
        };
        // Simulate onLabAction resolving before A2uiSurfaceHost commits the updated DataModel
        deferredCommit = () => ctrl.setServerState(nextSnap);
        return { ok: true, revision: nextSnap.revision, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const widget = doc.querySelector('[data-testid="what-if-lab-widget"]')!;
    const runBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    const announcement = doc.querySelector('[data-testid="lab-announcement"]')!;

    // Run 1 (with guess = "All 4")
    await React.act(async () => {
      runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
      await nextTick();
    });
    // RPC returned, but DataModel has not committed yet -> data-lab-busy must stay "true"
    expect(widget.getAttribute('data-lab-busy')).toBe('true');

    await React.act(async () => {
      deferredCommit?.();
      deferredCommit = null;
      await nextTick();
    });
    expect(widget.getAttribute('data-lab-busy')).toBeNull();
    expect(announcement.textContent).toBe('You expected: All 4. It handled 1 of 4. Stopping early quits.');

    // Advance past double-click cooldown for Run 2 (guess cleared -> different announcement)
    const nowSpy = vi.spyOn(performance, 'now');
    try {
      const baseNow = performance.now();
      nowSpy.mockReturnValue(baseNow + 1000);
      await React.act(async () => {
        runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(widget.getAttribute('data-lab-busy')).toBe('true');
      // Stale Run 1 announcement is still present while data-lab-busy="true"
      expect(announcement.textContent).toContain('You expected: All 4.');

      await React.act(async () => {
        deferredCommit?.();
        deferredCommit = null;
        await nextTick();
      });
      expect(widget.getAttribute('data-lab-busy')).toBeNull();
      const run2Announcement = announcement.textContent ?? '';
      expect(run2Announcement).toBe('It handled 1 of 4. Stopping early quits.');

      // Run 3 (identical settings, no guess -> must toggle \u200B before data-lab-busy clears)
      nowSpy.mockReturnValue(baseNow + 2000);
      await React.act(async () => {
        runBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(widget.getAttribute('data-lab-busy')).toBe('true');

      await React.act(async () => {
        deferredCommit?.();
        deferredCommit = null;
        await nextTick();
      });
      expect(widget.getAttribute('data-lab-busy')).toBeNull();
      const run3Announcement = announcement.textContent ?? '';
      expect(run3Announcement.replace(/\u200B/g, '')).toBe(run2Announcement.replace(/\u200B/g, ''));
      expect(run3Announcement).not.toBe(run2Announcement);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('SizeView without limitTokens announces cleanly on change, normal send, API refusal send, and reset (#139)', async () => {
    const askPrompts: string[] = [];
    const baseScreen: SizeScreen = {
      goal: 'Pick a setting and send.',
      controls: [
        {
          type: 'options',
          id: 'mode',
          label: 'Mode',
          start: 'ok',
          options: [
            { id: 'ok', label: 'Valid' },
            { id: 'bad', label: 'Too big' },
          ],
        },
      ],
      parts: [
        { id: 'req', name: 'Request', pieces: [{ text: '{ "mode": "ok" }', when: { mode: 'ok' } }, { text: '{ "mode": "bad" }', when: { mode: 'bad' } }] },
      ],
      sentSettings: null,
      reply: null,
    };

    let revision = 1;
    let actionCount = 0;
    const { Host } = createGenericLabHarness<
      SizeScreen,
      { settings: Record<string, string>; changed: boolean }
    >({
      kind: 'request_lab',
      form: 'size',
      initial: {
        revision,
        state: {
          lab: { form: 'size', actionCount, lastSubmissionId: null, screen: baseScreen },
          labDraft: { settings: { mode: 'ok' }, changed: false },
          completed: false,
        },
      },
      renderView: (context) => <SizeView context={context} />,
      onAskTutorAboutElement: (prompt) => {
        askPrompts.push(prompt);
      },
      onLabAction: async (ctrl, req) => {
        revision += 1;
        actionCount += 1;
        const actionType = (req.args.action as { type: string }).type;
        if (actionType === 'reset') {
          const resetSnap = {
            revision,
            state: {
              lab: { form: 'size', actionCount, lastSubmissionId: req.submissionId, screen: baseScreen },
              labDraft: { settings: { mode: 'ok' }, changed: false },
              completed: false,
            },
          };
          ctrl.setServerState(resetSnap);
          return { ok: true, revision, surface: resetSnap } as unknown as RpcResponse;
        }
        const settings = (req.args.labDraft as { settings: Record<string, string> }).settings;
        const isBad = settings.mode === 'bad';
        const nextScreen: SizeScreen = {
          ...baseScreen,
          sentSettings: settings,
          reply: isBad
            ? {
                code: '400 invalid_request_error: request exceeds limit',
                why: 'The request is larger than the limit.',
                error: true,
                addedParts: [],
              }
            : {
                code: '{"role":"assistant","content":[{"type":"text","text":"All good."}]}',
                why: 'The request fits.',
                addedParts: [],
              },
        };
        const nextSnap = {
          revision,
          state: {
            lab: { form: 'size', actionCount, lastSubmissionId: req.submissionId, screen: nextScreen },
            labDraft: { settings, changed: false },
            completed: false,
          },
        };
        ctrl.setServerState(nextSnap);
        return { ok: true, revision, surface: nextSnap } as unknown as RpcResponse;
      },
    });

    await React.act(async () => {
      root.render(<Host />);
    });

    const announcement = doc.querySelector('[data-testid="lab-announcement"]')!;
    const sendBtn = doc.querySelector('[data-testid="lab-act-button"]')!;
    const resetBtn = doc.querySelector('[data-testid="lab-reset-button"]')!;
    expect(doc.querySelector('[data-testid="lab-size-line"]')).toBeNull();

    const nowSpy = vi.spyOn(performance, 'now');
    let fakeNow = 100_000;
    nowSpy.mockImplementation(() => fakeNow);
    try {
      // 1. Send normal reply (no limitTokens -> no "undefined")
      await React.act(async () => {
        sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(announcement.textContent).toBe('Claude replies. The request fits.');
      expect(announcement.textContent).not.toContain('undefined');
      expect(doc.querySelector('[data-testid="lab-claude-replies"]')).not.toBeNull();

      // 2. Switch control to 'bad' -> clean change announcement (clears prior reply, no "undefined")
      const badInput = doc.querySelector('[data-testid="lab-option-bad"] input')!;
      await React.act(async () => {
        badInput.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }));
        await nextTick();
      });
      expect(announcement.textContent).toBe('Request updated. Reply cleared.');
      expect(announcement.textContent).not.toContain('undefined');

      // 3. Send API refusal row -> renders ApiErrorBox & announces "The API refuses. ..."
      fakeNow += 1_000;
      await React.act(async () => {
        sendBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(announcement.textContent).toBe('The API refuses. The request is larger than the limit.');
      expect(announcement.textContent).not.toContain('undefined');
      expect(doc.querySelector('[data-testid="lab-claude-replies"]')).toBeNull();
      const feedback = doc.querySelector('[data-testid="lab-feedback"]')!;
      expect(feedback).not.toBeNull();
      expect(feedback.getAttribute('data-tone')).toBe('wrong');

      // Clicking "Ask about this" uses ASK_ABOUT_API_ERROR
      const askBtn = doc.querySelector('[data-testid="lab-ask-button"]')!;
      await React.act(async () => {
        askBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(askPrompts).toEqual(['Explain this error from the API.']);

      // 4. Reset -> announces cleanly without "undefined"
      fakeNow += 1_000;
      await React.act(async () => {
        resetBtn.dispatchEvent(new MiniMouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        await nextTick();
      });
      expect(announcement.textContent).toBe('Reset to the start.');
      expect(announcement.textContent).not.toContain('undefined');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('ActionCards (columns) preserves the text span DOM node when switching readOnly true -> false (no checkmark-span reuse layout spike)', async () => {
    const cards = [
      { id: 'f-start', text: 'The stock is in the private database.', checked: true, disabled: false },
      { id: 'f-other', text: 'The stock is on the public web page.', checked: false, disabled: false },
    ];

    let setReadOnly!: (next: boolean) => void;
    function Host() {
      const [readOnly, updateReadOnly] = useState(true);
      setReadOnly = updateReadOnly;
      return <ActionCards label="Fact" columns readOnly={readOnly} cards={cards} onChoose={() => {}} />;
    }

    await React.act(async () => {
      root.render(<Host />);
    });

    const startLabel = doc.querySelector('[data-testid="lab-card-f-start"]')!;
    const spansBefore = startLabel.querySelectorAll('span');
    expect(spansBefore).toHaveLength(2);
    const checkSpanBefore = spansBefore[0];
    const textSpanBefore = spansBefore[1];
    expect(checkSpanBefore.getAttribute('aria-hidden')).toBe('true');
    expect(textSpanBefore.textContent).toContain('The stock is in the private database.');

    await React.act(async () => {
      setReadOnly(false);
    });

    const spansAfter = startLabel.querySelectorAll('span');
    expect(spansAfter).toHaveLength(1);
    const textSpanAfter = spansAfter[0];
    expect(textSpanAfter).toBe(textSpanBefore);
    expect(textSpanAfter).not.toBe(checkSpanBefore);
    expect(textSpanAfter.textContent).toContain('The stock is in the private database.');

    // Round-trip false -> true -> false also preserves the text span identity.
    await React.act(async () => {
      setReadOnly(true);
    });
    const spansLockedAgain = startLabel.querySelectorAll('span');
    expect(spansLockedAgain).toHaveLength(2);
    expect(spansLockedAgain[1]).toBe(textSpanBefore);

    await React.act(async () => {
      setReadOnly(false);
    });
    const spansUnlockedAgain = startLabel.querySelectorAll('span');
    expect(spansUnlockedAgain).toHaveLength(1);
    expect(spansUnlockedAgain[0]).toBe(textSpanBefore);
  });

  it('ActionCards (stacked, without letter) preserves the text span DOM node across readOnly toggles', async () => {
    const cards = [
      { id: 'row-1', text: 'First sentence of the case.', checked: true, disabled: false },
      { id: 'row-2', text: 'Second sentence of the case.', checked: false, disabled: false },
    ];

    let setReadOnly!: (next: boolean) => void;
    function Host() {
      const [readOnly, updateReadOnly] = useState(true);
      setReadOnly = updateReadOnly;
      return <ActionCards label="Sentences" readOnly={readOnly} cards={cards} onChoose={() => {}} />;
    }

    await React.act(async () => {
      root.render(<Host />);
    });

    const rowLabel = doc.querySelector('[data-testid="lab-card-row-1"]')!;
    const spansBefore = rowLabel.querySelectorAll('span');
    expect(spansBefore).toHaveLength(3);
    const checkSpanBefore = spansBefore[0];
    const textSpanBefore = spansBefore[1];
    expect(checkSpanBefore.getAttribute('aria-hidden')).toBe('true');
    expect(textSpanBefore.textContent).toContain('First sentence of the case.');

    await React.act(async () => {
      setReadOnly(false);
    });

    const spansAfter = rowLabel.querySelectorAll('span');
    expect(spansAfter).toHaveLength(2);
    const textSpanAfter = spansAfter[0];
    expect(textSpanAfter).toBe(textSpanBefore);
    expect(textSpanAfter).not.toBe(checkSpanBefore);
    expect(textSpanAfter.textContent).toContain('First sentence of the case.');

    await React.act(async () => {
      setReadOnly(true);
    });
    const spansLockedAgain = rowLabel.querySelectorAll('span');
    expect(spansLockedAgain).toHaveLength(3);
    expect(spansLockedAgain[0].getAttribute('aria-hidden')).toBe('true');
    expect(spansLockedAgain[1]).toBe(textSpanBefore);
  });
});
