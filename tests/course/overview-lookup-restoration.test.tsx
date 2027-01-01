import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY,
  OVERVIEW_LOOKUP_STORAGE_KEY,
  OverviewLookupRestoration,
  consumeOverviewLookupState,
  getOverviewLookupStorageKey,
  saveOverviewLookupState,
} from '@/components/course/OverviewLookupRestoration';

function createMemoryStorage(): {
  storage: Storage;
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
  return { storage, map };
}

describe('Ticket #220 — OverviewLookupRestoration per-exam sessionStorage scoping', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('derives per-exam sessionStorage keys and keeps legacy key constant distinct', () => {
    expect(OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY).toBe('introspect:overview-lookup:v1');
    expect(getOverviewLookupStorageKey('ccar-f')).toBe('introspect:overview-lookup:v1:ccar-f');
    expect(getOverviewLookupStorageKey('demo-f')).toBe('introspect:overview-lookup:v1:demo-f');
    expect(getOverviewLookupStorageKey('ccar-p')).toBe('introspect:overview-lookup:v1:ccar-p');
    expect(getOverviewLookupStorageKey(null)).toBe('introspect:overview-lookup:v1:ccar-f');
    expect(OVERVIEW_LOOKUP_STORAGE_KEY).toBe('introspect:overview-lookup:v1:ccar-f');
  });

  it('writes examId in the payload and isolates ccar-f and demo-f entries completely', () => {
    const { storage, map } = createMemoryStorage();

    saveOverviewLookupState({ section: 'words', scrollY: 420.4 }, storage, 'ccar-f');
    saveOverviewLookupState(
      { section: 'differences', diffId: 'diff_demo_1', scrollY: 910 },
      storage,
      'demo-f'
    );

    const rawCcarf = JSON.parse(map.get('introspect:overview-lookup:v1:ccar-f') ?? '{}') as Record<
      string,
      unknown
    >;
    const rawDemof = JSON.parse(map.get('introspect:overview-lookup:v1:demo-f') ?? '{}') as Record<
      string,
      unknown
    >;
    expect(rawCcarf).toEqual({ section: 'words', scrollY: 420, examId: 'ccar-f' });
    expect(rawDemof).toEqual({
      section: 'differences',
      diffId: 'diff_demo_1',
      scrollY: 910,
      examId: 'demo-f',
    });

    // Consuming demo-f restores ONLY demo-f and leaves ccar-f untouched
    expect(consumeOverviewLookupState(storage, 'demo-f')).toEqual({
      section: 'differences',
      diffId: 'diff_demo_1',
      scrollY: 910,
    });
    expect(map.has('introspect:overview-lookup:v1:demo-f')).toBe(false);
    expect(map.has('introspect:overview-lookup:v1:ccar-f')).toBe(true);

    // Consuming a third exam returns null and still leaves ccar-f untouched
    expect(consumeOverviewLookupState(storage, 'ccar-p')).toBeNull();
    expect(map.has('introspect:overview-lookup:v1:ccar-f')).toBe(true);

    // Consuming ccar-f restores ccar-f and removes its key
    expect(consumeOverviewLookupState(storage, 'ccar-f')).toEqual({
      section: 'words',
      scrollY: 420,
    });
    expect(map.has('introspect:overview-lookup:v1:ccar-f')).toBe(false);
  });

  it('rejects a payload whose embedded examId does not match the requested exam', () => {
    const { storage, map } = createMemoryStorage();
    map.set(
      'introspect:overview-lookup:v1:demo-f',
      JSON.stringify({ section: 'words', scrollY: 300, examId: 'ccar-f' })
    );

    expect(consumeOverviewLookupState(storage, 'demo-f')).toBeNull();
    expect(map.has('introspect:overview-lookup:v1:demo-f')).toBe(false);
  });

  it('reads and clears legacy un-scoped introspect:overview-lookup:v1 ONLY on ccar-f', () => {
    const { storage, map } = createMemoryStorage();
    map.set(
      OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY,
      JSON.stringify({ section: 'differences', diffId: 'diff_legacy_1', scrollY: 777 })
    );

    // Non-ccar-f exams MUST NEVER restore OR clear the legacy key
    expect(consumeOverviewLookupState(storage, 'demo-f')).toBeNull();
    expect(consumeOverviewLookupState(storage, 'ccar-p')).toBeNull();
    expect(consumeOverviewLookupState(storage, 'ccdv-f')).toBeNull();
    expect(map.has(OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY)).toBe(true);

    // ccar-f restores the legacy entry and clears the legacy key
    expect(consumeOverviewLookupState(storage, 'ccar-f')).toEqual({
      section: 'differences',
      diffId: 'diff_legacy_1',
      scrollY: 777,
    });
    expect(map.has(OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY)).toBe(false);
  });

  it('mounted OverviewLookupRestoration restores only its examCode and ignores other exams and legacy storage on non-ccar-f', async () => {
    const { storage, map } = createMemoryStorage();
    map.set(
      OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY,
      JSON.stringify({ section: 'words', scrollY: 222 })
    );
    map.set(
      'introspect:overview-lookup:v1:ccar-f',
      JSON.stringify({ section: 'words', scrollY: 333, examId: 'ccar-f' })
    );
    map.set(
      'introspect:overview-lookup:v1:demo-f',
      JSON.stringify({
        section: 'differences',
        diffId: 'diff_demo_2',
        scrollY: 640,
        examId: 'demo-f',
      })
    );

    const wordsDetails = {
      open: false,
      getAttribute: (name: string) => (name === 'data-testid' ? 'overview-section-words' : null),
    };
    const diffsDetails = {
      open: false,
      getAttribute: (name: string) =>
        name === 'data-testid' ? 'overview-section-differences' : null,
    };
    const diffItemDetails = {
      open: false,
      getAttribute: (name: string) =>
        name === 'data-testid' ? 'guide-diff-item-diff_demo_2' : null,
    };

    const scrollTo = vi.fn();
    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();

    const fakeDocument = {
      nodeType: 9,
      activeElement: null as unknown,
      createElement: (tag: string) => ({
        nodeType: 1,
        tagName: tag.toUpperCase(),
        style: {},
        attrs: new Map<string, string>(),
        childNodes: [] as unknown[],
        setAttribute(name: string, val: string) {
          this.attrs.set(name, String(val));
        },
        getAttribute(name: string) {
          return this.attrs.get(name) ?? null;
        },
        removeAttribute(name: string) {
          this.attrs.delete(name);
        },
        appendChild(child: unknown) {
          this.childNodes.push(child);
          return child;
        },
        removeChild(child: unknown) {
          const idx = this.childNodes.indexOf(child);
          if (idx >= 0) this.childNodes.splice(idx, 1);
          return child;
        },
      }),
      createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text }),
      querySelectorAll: () => [wordsDetails, diffsDetails, diffItemDetails],
      addEventListener: (type: string, fn: EventListener) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
    };

    const fakeWindow = {
      sessionStorage: storage,
      scrollY: 0,
      scrollTo,
      document: fakeDocument,
      HTMLIFrameElement: class HTMLIFrameElement {},
      addEventListener: (type: string, fn: EventListener) => {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
    };
    (fakeDocument as Record<string, unknown>).defaultView = fakeWindow;

    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('HTMLIFrameElement', fakeWindow.HTMLIFrameElement);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    const container = {
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: fakeDocument,
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      childNodes: [] as unknown[],
      addEventListener() {},
      removeEventListener() {},
      appendChild(child: unknown) {
        this.childNodes.push(child);
        return child;
      },
      removeChild(child: unknown) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        return child;
      },
    };

    let root: Root | null = null;
    try {
      const { createRoot } = await import('react-dom/client');
      root = createRoot(container as unknown as HTMLElement);
      await act(async () => {
        root!.render(React.createElement(OverviewLookupRestoration, { examCode: 'demo-f' }));
      });

      expect(diffsDetails.open).toBe(true);
      expect(diffItemDetails.open).toBe(true);
      expect(wordsDetails.open).toBe(false);
      expect(scrollTo).toHaveBeenCalledWith({ top: 640, left: 0, behavior: 'auto' });

      // demo-f consumed ONLY its own key; ccar-f and legacy keys remain untouched
      expect(map.has('introspect:overview-lookup:v1:demo-f')).toBe(false);
      expect(map.has('introspect:overview-lookup:v1:ccar-f')).toBe(true);
      expect(map.has(OVERVIEW_LOOKUP_LEGACY_STORAGE_KEY)).toBe(true);
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
    }
  });
});
