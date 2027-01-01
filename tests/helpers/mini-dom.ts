/**
 * Small DOM stand-in for mounting client components with React 19 in the Vitest
 * Node environment: a node tree, event capture and bubbling, and `data-testid` lookup.
 */

type Listener = (ev: MiniEvent) => void;

export class MiniEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable = true;
  readonly timeStamp = Date.now();
  defaultPrevented = false;
  stopped = false;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    Object.assign(this, init);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
}

export class MiniNode {
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners: { type: string; listener: Listener; capture: boolean }[] = [];
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    public ownerDocument: MiniDocument | null,
    public nodeValue: string | null = null
  ) {}
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent(): string {
    return this.nodeType === 3
      ? (this.nodeValue ?? '')
      : this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (value) this.appendChild(this.ownerDocument!.createTextNode(value));
  }
  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null);
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    this.childNodes = this.childNodes.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }
  contains(other: MiniNode | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  addEventListener(type: string, listener: Listener, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    this.listeners.push({ type, listener, capture });
  }
  removeEventListener(type: string, listener: Listener, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    this.listeners = this.listeners.filter(
      (l) => !(l.type === type && l.listener === listener && l.capture === capture)
    );
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this;
    const path: MiniNode[] = [];
    for (let n: MiniNode | null = this; n; n = n.parentNode) path.push(n);
    const run = (node: MiniNode, capture: boolean) => {
      for (const l of node.listeners.filter((x) => x.type === ev.type && x.capture === capture)) {
        ev.currentTarget = node;
        l.listener(ev);
      }
    };
    for (const node of [...path].reverse()) if (!ev.stopped) run(node, true);
    for (const node of ev.bubbles ? path : [this]) if (!ev.stopped) run(node, false);
    return !ev.defaultPrevented;
  }
}

export class MiniElement extends MiniNode {
  readonly tagName: string;
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  readonly style: Record<string, unknown> = { setProperty() {} };
  private readonly attrs = new Map<string, string>();
  checked = false;
  disabled = false;
  value = '';
  name = '';
  type = '';
  constructor(tag: string, doc: MiniDocument) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name.toLowerCase(), String(value));
  }
  removeAttribute(name: string) {
    this.attrs.delete(name.toLowerCase());
  }
  getAttribute(name: string) {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }
  hasAttribute(name: string) {
    return this.attrs.has(name.toLowerCase());
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  querySelectorAll(): MiniElement[] {
    return [];
  }
  querySelector(): null {
    return null;
  }
  closest(): null {
    return null;
  }
  focus() {}
  blur() {}
  scrollIntoView() {}
  scrollTo() {}
  hidePopover() {}
  showPopover() {}
  showModal() {}
  close() {}
  findAll(match: (el: MiniElement) => boolean): MiniElement[] {
    return this.childNodes.flatMap((child) =>
      child instanceof MiniElement ? [...(match(child) ? [child] : []), ...child.findAll(match)] : []
    );
  }
  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute('data-testid') === testId)[0] ?? null;
  }
}

export class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement;
  readonly body: MiniElement;
  activeElement: MiniElement;
  visibilityState = 'visible';
  defaultView: unknown = null;
  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = this.appendChild(new MiniElement('html', this));
    this.body = this.documentElement.appendChild(new MiniElement('body', this));
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string) {
    return new MiniNode(3, '#text', this, String(text));
  }
  createComment(text: string) {
    return new MiniNode(8, '#comment', this, text);
  }
  getElementById(): null {
    return null;
  }
  querySelectorAll(): MiniElement[] {
    return [];
  }
}

export function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => void store.delete(key),
    setItem: (key, value) => void store.set(key, String(value)),
  };
}

/** Builds a document and window; pass each entry of `globals` to `vi.stubGlobal`. */
export function createMiniDom(pathname: string) {
  const doc = new MiniDocument();
  const win = Object.assign(new MiniNode(0, '#window', doc), {
    document: doc,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: class {},
    localStorage: createMemoryStorage(),
    sessionStorage: createMemoryStorage(),
    location: { pathname, search: '', hash: '' },
    history: {
      state: null as unknown,
      pushState(state: unknown) {
        this.state = state;
      },
      replaceState(state: unknown) {
        this.state = state;
      },
      back() {},
    },
    scrollY: 0,
    scrollTo() {},
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    getSelection: () => null,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  doc.defaultView = win;
  return {
    doc,
    win,
    globals: {
      window: win,
      document: doc,
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLInputElement: MiniElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    } as Record<string, unknown>,
  };
}
