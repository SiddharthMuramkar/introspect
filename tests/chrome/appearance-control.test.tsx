import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPEARANCE_STORAGE_KEY } from '@/lib/brand';
import { AppearanceControl } from '@/components/chrome/AppearanceControl';

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  out: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) out.push(el);
    if (el.props && 'children' in el.props) {
      findElements(el.props.children as React.ReactNode, predicate, out);
    }
  }
  return out;
}

async function mountAppearanceControl(initialStored?: string | null) {
  const storageMap = new Map<string, string>();
  if (initialStored) storageMap.set(APPEARANCE_STORAGE_KEY, initialStored);

  const metaEl = { name: 'color-scheme', content: 'light dark' };
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const focusSpies = [vi.fn(), vi.fn(), vi.fn()];

  const mockWindow = {
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
  };

  const mockDocument = {
    querySelector: (selector: string) =>
      selector === 'meta[name="color-scheme"]' ? metaEl : null,
    createElement: () => metaEl,
    head: { appendChild: vi.fn() },
  };

  vi.stubGlobal('window', mockWindow);
  vi.stubGlobal('document', mockDocument);

  const stateSlots: unknown[] = [];
  const refSlots: Array<{ current: unknown }> = [];
  const effectQueue: Array<() => void | (() => void)> = [];
  const cleanups: Array<() => void> = [];
  let stateCursor = 0;
  let refCursor = 0;
  let ranEffects = false;

  const actualReact = await vi.importActual<typeof import('react')>('react');
  const useStateMock = <T,>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] => {
    const idx = stateCursor++;
    if (!(idx in stateSlots)) {
      stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
    }
    const setter: React.Dispatch<React.SetStateAction<T>> = (update) => {
      const prev = stateSlots[idx] as T;
      stateSlots[idx] =
        typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
    };
    return [stateSlots[idx] as T, setter];
  };
  const useRefMock = <T,>(initial: T) => {
    const idx = refCursor++;
    if (!(idx in refSlots)) {
      refSlots[idx] = { current: initial };
    }
    return refSlots[idx] as React.MutableRefObject<T>;
  };
  const useEffectMock = (cb: () => void | (() => void)) => {
    if (!ranEffects) effectQueue.push(cb);
  };

  vi.resetModules();
  vi.doMock('react', () => ({
    ...actualReact,
    default: {
      ...actualReact,
      useState: useStateMock,
      useRef: useRefMock,
      useEffect: useEffectMock,
    },
    useState: useStateMock,
    useRef: useRefMock,
    useEffect: useEffectMock,
  }));

  const mod = await import('@/components/chrome/AppearanceControl');

  const render = () => {
    stateCursor = 0;
    refCursor = 0;
    const tree = mod.AppearanceControl();
    // Attach mock button focus spies to the buttonRefs array
    const buttons = findElements(tree, (el) => el.type === 'button');
    buttons.forEach((btn, idx) => {
      const refCb = btn.props.ref;
      if (typeof refCb === 'function') {
        (refCb as (el: unknown) => void)({ focus: focusSpies[idx] });
      }
    });
    if (!ranEffects) {
      ranEffects = true;
      for (const effect of effectQueue) {
        const cleanup = effect();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
    }
    return tree;
  };

  let tree = render();
  // Re-render once after mount effect hydrates stored preference
  tree = render();

  return {
    getTree: () => tree,
    rerender: () => {
      tree = render();
      return tree;
    },
    getButtons: () => findElements(tree, (el) => el.type === 'button'),
    metaEl,
    storageMap,
    focusSpies,
    dispatchStorage: (key: string | null, newValue: string | null) => {
      for (const fn of listeners.get('storage') ?? []) {
        fn({ key, newValue });
      }
      tree = render();
    },
    unmount: () => {
      for (const fn of cleanups) fn();
    },
  };
}

describe('AppearanceControl', () => {
  afterEach(() => {
    vi.doUnmock('react');
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('renders an accessible 3-way System/Light/Dark radiogroup defaulting to System on SSR', () => {
    const html = renderToStaticMarkup(React.createElement(AppearanceControl));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Appearance"');
    expect(html).toContain('>System</button>');
    expect(html).toContain('>Light</button>');
    expect(html).toContain('>Dark</button>');
    expect((html.match(/role="radio"/g) ?? []).length).toBe(3);
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(1);
    expect((html.match(/tabindex="0"/gi) ?? []).length).toBe(1);
  });

  it('persists Light/Dark in localStorage, updates color-scheme meta, supports keyboard navigation, and syncs cross-tab storage events', async () => {
    const inst = await mountAppearanceControl('dark');
    try {
      // Hydrates persisted Dark preference into meta[name="color-scheme"]
      expect(inst.metaEl.content).toBe('dark');
      let buttons = inst.getButtons();
      expect(buttons[2].props['aria-checked']).toBe(true);
      expect(buttons[2].props.tabIndex).toBe(0);

      // Click Light -> persists 'light' and updates meta
      (buttons[1].props.onClick as () => void)();
      inst.rerender();
      buttons = inst.getButtons();
      expect(buttons[1].props['aria-checked']).toBe(true);
      expect(inst.storageMap.get(APPEARANCE_STORAGE_KEY)).toBe('light');
      expect(inst.metaEl.content).toBe('light');

      // Keyboard ArrowRight from Light -> selects Dark and moves focus
      const preventDefault = vi.fn();
      (buttons[1].props.onKeyDown as (e: unknown) => void)({
        key: 'ArrowRight',
        preventDefault,
      });
      inst.rerender();
      buttons = inst.getButtons();
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(buttons[2].props['aria-checked']).toBe(true);
      expect(inst.focusSpies[2]).toHaveBeenCalledOnce();
      expect(inst.storageMap.get(APPEARANCE_STORAGE_KEY)).toBe('dark');
      expect(inst.metaEl.content).toBe('dark');

      // Keyboard Home -> selects System, removes localStorage key, restores 'light dark'
      (buttons[2].props.onKeyDown as (e: unknown) => void)({
        key: 'Home',
        preventDefault: vi.fn(),
      });
      inst.rerender();
      buttons = inst.getButtons();
      expect(buttons[0].props['aria-checked']).toBe(true);
      expect(inst.focusSpies[0]).toHaveBeenCalledOnce();
      expect(inst.storageMap.has(APPEARANCE_STORAGE_KEY)).toBe(false);
      expect(inst.metaEl.content).toBe('light dark');

      // Cross-tab storage event syncs another tab's change immediately
      inst.dispatchStorage(APPEARANCE_STORAGE_KEY, 'dark');
      buttons = inst.getButtons();
      expect(buttons[2].props['aria-checked']).toBe(true);
      expect(inst.metaEl.content).toBe('dark');

      // Unrelated storage key does not override preference
      inst.dispatchStorage('unrelated-key', 'light');
      expect(inst.metaEl.content).toBe('dark');

      // Clearing storage (key === null) resets to System
      inst.storageMap.clear();
      inst.dispatchStorage(null, null);
      buttons = inst.getButtons();
      expect(buttons[0].props['aria-checked']).toBe(true);
      expect(inst.metaEl.content).toBe('light dark');
    } finally {
      inst.unmount();
    }
  });
});
