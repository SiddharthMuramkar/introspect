import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import {
  hasLearnerAskedOnCurrentStep,
  TutorStartersPanel,
  type TutorStartersPanelProps,
} from '@/components/lesson/TutorStartersPanel';

function openerMessage(beatId: string, seq: number, text = 'Step opener prompt'): UIMessage {
  return {
    id: `step_opener_${beatId}_${seq}`,
    role: 'assistant',
    parts: [{ type: 'text', text }],
  };
}

function userMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: 'user',
    parts: [{ type: 'text', text }],
  };
}

function assistantMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: 'assistant',
    parts: [{ type: 'text', text }],
  };
}

describe('hasLearnerAskedOnCurrentStep', () => {
  it('returns false when there are no messages', () => {
    expect(hasLearnerAskedOnCurrentStep([])).toBe(false);
  });

  it('returns false when only the current step opener is present', () => {
    expect(hasLearnerAskedOnCurrentStep([openerMessage('beat_1', 1)])).toBe(false);
  });

  it('returns true when the learner has asked a question after the opener', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('usr_1', 'What runs the loop?'),
      ])
    ).toBe(true);
  });

  it('returns true across reload when opener, user question, and assistant reply are present', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('usr_1', 'What runs the loop?'),
        assistantMessage('asst_1', 'The model drives each iteration.'),
      ])
    ).toBe(true);
  });

  it('returns false after moving to a new step whose opener is appended at the end', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('usr_1', 'What runs the loop?'),
        assistantMessage('asst_1', 'The model drives each iteration.'),
        openerMessage('beat_2', 4),
      ])
    ).toBe(false);
  });

  it('returns true when the learner asks on a later step after a second opener', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('usr_1', 'First step question'),
        assistantMessage('asst_1', 'First step answer'),
        openerMessage('beat_2', 4),
        userMessage('usr_2', 'Second step question'),
        assistantMessage('asst_2', 'Second step answer'),
      ])
    ).toBe(true);
  });

  it('returns false for whitespace-only user messages', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('usr_blank', '   \n\t  '),
      ])
    ).toBe(false);
  });

  it('returns false for user messages with no text parts', () => {
    const nonTextUser: UIMessage = {
      id: 'usr_empty_parts',
      role: 'user',
      parts: [],
    };
    expect(hasLearnerAskedOnCurrentStep([openerMessage('beat_1', 1), nonTextUser])).toBe(false);
  });

  it('returns false again when an optimistic user message is rolled back on error', () => {
    const base = [openerMessage('beat_1', 1)];
    const withOptimistic = [...base, userMessage('opt_1', 'What does the harness do?')];
    expect(hasLearnerAskedOnCurrentStep(withOptimistic)).toBe(true);
    expect(hasLearnerAskedOnCurrentStep(base)).toBe(false);
  });

  it('returns true for a user message even when no step opener precedes it', () => {
    expect(hasLearnerAskedOnCurrentStep([userMessage('usr_1', 'Why not script it?')])).toBe(true);
  });

  it('does not treat a user message with a spoofed step_opener_ id as an assistant opener', () => {
    expect(
      hasLearnerAskedOnCurrentStep([
        openerMessage('beat_1', 1),
        userMessage('step_opener_spoof_2', 'Real learner question'),
      ])
    ).toBe(true);
  });
});

const SAMPLE_STARTERS = [
  'What does the harness do?',
  'Show me a real example',
  'Why not script the steps?',
];

function makePanelProps(
  overrides: Partial<TutorStartersPanelProps> = {}
): TutorStartersPanelProps {
  return {
    stepKey: 'beat_1_loop',
    starters: SAMPLE_STARTERS,
    hasAskedOnStep: false,
    disabled: false,
    showAnotherWayDisabled: false,
    onSelectStarter: () => {},
    onShowAnotherWay: () => {},
    ...overrides,
  };
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('TutorStartersPanel rendering', () => {
  it('renders all 3 starters, no toggle, and full-width Show me another way when unasked', () => {
    const html = renderToStaticMarkup(
      React.createElement(TutorStartersPanel, makePanelProps({ hasAskedOnStep: false }))
    );

    expect(html).toContain('Try asking');
    expect(html).toContain('data-testid="tutor-starters"');
    expect(html).toContain('aria-label="Suggested questions"');
    expect(html).toContain('data-testid="tutor-starter-0"');
    expect(html).toContain('data-testid="tutor-starter-1"');
    expect(html).toContain('data-testid="tutor-starter-2"');
    for (const starter of SAMPLE_STARTERS) {
      expect(stripHtml(html)).toContain(starter);
    }

    // No toggle button before the learner asks on this step
    expect(html).not.toContain('data-testid="tutor-starters-toggle"');

    // Preserves #102 starter styling (no boxed surface/border or loud accent fill) with 44px mobile touch target
    const starter0Match = html.match(/<button[^>]*data-testid="tutor-starter-0"[^>]*>/);
    expect(starter0Match).not.toBeNull();
    expect(starter0Match![0]).toContain(
      'group -mx-2 flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ui text-ink-body transition-colors hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10'
    );

    // Full-width "Show me another way" with neutral Editorial Obsidian classes and muted Layers icon
    const showAnotherBtnMatch = html.match(
      /<button[^>]*data-testid="show-another-way-button"[^>]*>[\s\S]*?<\/button>/
    );
    expect(showAnotherBtnMatch).not.toBeNull();
    expect(showAnotherBtnMatch![0]).toContain(
      'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-line-strong bg-surface px-3.5 py-2.5 text-ui font-medium text-ink-body transition-colors hover:border-ink-muted hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10'
    );
    expect(stripHtml(showAnotherBtnMatch![0])).toBe('Show me another way');
    expect(showAnotherBtnMatch![0]).toContain('lucide-layers');
    expect(showAnotherBtnMatch![0]).toContain('text-ink-muted');
  });

  it('respects disabled and showAnotherWayDisabled independently', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        TutorStartersPanel,
        makePanelProps({ disabled: true, showAnotherWayDisabled: false })
      )
    );
    const starter0Tag = html.match(/<button[^>]*data-testid="tutor-starter-0"[^>]*>/)?.[0] ?? '';
    const showAnotherTag =
      html.match(/<button[^>]*data-testid="show-another-way-button"[^>]*>/)?.[0] ?? '';
    expect(starter0Tag).toContain('disabled=""');
    expect(showAnotherTag).not.toContain('disabled=');

    const html2 = renderToStaticMarkup(
      React.createElement(
        TutorStartersPanel,
        makePanelProps({ disabled: false, showAnotherWayDisabled: true })
      )
    );
    const starter0Tag2 = html2.match(/<button[^>]*data-testid="tutor-starter-0"[^>]*>/)?.[0] ?? '';
    const showAnotherTag2 =
      html2.match(/<button[^>]*data-testid="show-another-way-button"[^>]*>/)?.[0] ?? '';
    expect(starter0Tag2).not.toContain('disabled=');
    expect(showAnotherTag2).toContain('disabled=""');
  });

  it('renders only full-width Show me another way when starters is empty', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        TutorStartersPanel,
        makePanelProps({ starters: [], hasAskedOnStep: false })
      )
    );
    expect(html).not.toContain('data-testid="tutor-starters"');
    expect(html).not.toContain('data-testid="tutor-starters-toggle"');
    expect(html).not.toContain('Try asking');
    expect(html).toContain('data-testid="show-another-way-button"');
    expect(html).toContain('w-full');
  });

  it('folds starters behind compact Suggested questions toggle and keeps Show me another way on one row when asked', () => {
    const html = renderToStaticMarkup(
      React.createElement(TutorStartersPanel, makePanelProps({ hasAskedOnStep: true }))
    );

    // Starters list is hidden while folded
    expect(html).not.toContain('data-testid="tutor-starters"');
    expect(html).not.toContain('data-testid="tutor-starter-0"');
    expect(html).not.toContain('Try asking');

    // Toggle button has accessible disclosure attributes (omitting aria-controls while collapsed to avoid dangling IDREF)
    const toggleMatch = html.match(
      /<button[^>]*data-testid="tutor-starters-toggle"[^>]*>[\s\S]*?<\/button>/
    );
    expect(toggleMatch).not.toBeNull();
    expect(stripHtml(toggleMatch![0])).toBe('Suggested questions');
    expect(toggleMatch![0]).toContain('aria-expanded="false"');
    expect(toggleMatch![0]).not.toMatch(/aria-controls=/);
    expect(toggleMatch![0]).toContain('lucide-chevron-down');
    expect(toggleMatch![0]).not.toContain('rotate-180');
    expect(toggleMatch![0]).toContain('whitespace-nowrap');
    expect(toggleMatch![0]).toContain('sm:min-h-9');
    expect(toggleMatch![0]).toContain('min-h-11');
    expect(toggleMatch![0]).toContain('px-2.5');
    expect(toggleMatch![0]).toContain('py-1.5');
    expect(toggleMatch![0]).toContain('text-note');
    expect(toggleMatch![0]).not.toContain('truncate');

    // "Show me another way" stays visible with full label and Layers icon in compact single-row action bar
    const showAnotherMatch = html.match(
      /<button[^>]*data-testid="show-another-way-button"[^>]*>[\s\S]*?<\/button>/
    );
    expect(showAnotherMatch).not.toBeNull();
    expect(stripHtml(showAnotherMatch![0])).toBe('Show me another way');
    expect(showAnotherMatch![0]).toContain('lucide-layers');
    expect(showAnotherMatch![0]).toContain('text-ink-muted');
    expect(showAnotherMatch![0]).toContain('whitespace-nowrap');
    expect(showAnotherMatch![0]).toContain('sm:min-h-9');
    expect(showAnotherMatch![0]).toContain('min-h-11');
    expect(showAnotherMatch![0]).toContain('px-2.5');
    expect(showAnotherMatch![0]).toContain('py-1.5');
    expect(showAnotherMatch![0]).toContain('text-note');
    expect(showAnotherMatch![0]).not.toContain('truncate');

    // Compact action row wraps cleanly without truncation and uses compact mb-2 spacing
    expect(html).toContain('flex flex-wrap items-center gap-1.5');
    expect(html).toContain('mb-2');
  });

  it('renders all 3 starters and aria-expanded="true" when asked and unfolded via initialExpanded', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        TutorStartersPanel,
        makePanelProps({ hasAskedOnStep: true, initialExpanded: true })
      )
    );

    expect(html).toContain('Try asking');
    expect(html).toContain('data-testid="tutor-starters"');
    expect(html).toContain('data-testid="tutor-starter-0"');
    expect(html).toContain('data-testid="tutor-starter-1"');
    expect(html).toContain('data-testid="tutor-starter-2"');
    for (const starter of SAMPLE_STARTERS) {
      expect(stripHtml(html)).toContain(starter);
    }

    const toggleMatch = html.match(
      /<button[^>]*data-testid="tutor-starters-toggle"[^>]*>[\s\S]*?<\/button>/
    );
    expect(toggleMatch).not.toBeNull();
    expect(stripHtml(toggleMatch![0])).toBe('Suggested questions');
    expect(toggleMatch![0]).toContain('aria-expanded="true"');
    expect(toggleMatch![0]).toContain('rotate-180');

    // aria-controls matches the rendered starters container id
    const ariaControls = toggleMatch![0].match(/aria-controls="([^"]+)"/)?.[1];
    expect(ariaControls).toBeTruthy();
    expect(html).toContain(`id="${ariaControls}"`);

    // Show me another way remains visible
    expect(html).toContain('data-testid="show-another-way-button"');
    expect(stripHtml(html)).toContain('Show me another way');
  });

  it('omits toggle and renders full-width Show me another way when asked on a step with no starters', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        TutorStartersPanel,
        makePanelProps({ starters: [], hasAskedOnStep: true })
      )
    );
    expect(html).not.toContain('data-testid="tutor-starters"');
    expect(html).not.toContain('data-testid="tutor-starters-toggle"');
    expect(html).toContain('data-testid="show-another-way-button"');
    expect(html).toContain('w-full');
    expect(html).toContain('mb-3');
  });
});

type AnyElement = React.ReactElement<Record<string, unknown>>;

function findElements(
  node: React.ReactNode,
  predicate: (el: AnyElement) => boolean,
  out: AnyElement[] = []
): AnyElement[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (React.isValidElement(node)) {
    const el = node as AnyElement;
    if (predicate(el)) out.push(el);
    findElements(el.props.children as React.ReactNode, predicate, out);
  }
  return out;
}

function findByTestId(tree: React.ReactNode, testId: string): AnyElement | undefined {
  return findElements(tree, (el) => el.props['data-testid'] === testId)[0];
}

async function withPanelHarness<T>(
  run: (ctx: {
    Component: typeof TutorStartersPanel;
    mount: (initialProps: TutorStartersPanelProps) => {
      tree: () => AnyElement | null;
      rerender: (nextProps: TutorStartersPanelProps) => void;
      flush: () => void;
      unmount: () => void;
    };
    doc: { body: object; activeElement: object | null };
    flushRaf: () => void;
  }) => Promise<T>
): Promise<T> {
  let stateSlots: unknown[] = [];
  let effectSlots: Array<{
    deps: unknown[] | undefined;
    cleanup: (() => void) | void;
    fn: () => (() => void) | void;
  }> = [];
  let cursor = 0;
  let dirty = false;
  let mounted = false;
  let pendingEffects: number[] = [];

  const depsChanged = (prev: unknown[] | undefined, next: unknown[] | undefined) => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const hooks = {
    useState: <S,>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] => {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => S)() : initial;
      }
      const setState = (next: S | ((prev: S) => S)) => {
        const prev = stateSlots[idx] as S;
        const resolved = typeof next === 'function' ? (next as (p: S) => S)(prev) : next;
        if (!Object.is(prev, resolved)) {
          stateSlots[idx] = resolved;
          dirty = true;
        }
      };
      return [stateSlots[idx] as S, setState];
    },
    useRef: <R,>(initial: R): { current: R } => {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: initial };
      }
      return stateSlots[idx] as { current: R };
    },
    useId: () => {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = `starters-id-${idx}`;
      }
      return stateSlots[idx] as string;
    },
    useCallback: <F extends (...args: never[]) => unknown>(fn: F, deps?: unknown[]): F => {
      const idx = cursor++;
      const prev = stateSlots[idx] as { fn: F; deps?: unknown[] } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        stateSlots[idx] = { fn, deps };
      }
      return (stateSlots[idx] as { fn: F }).fn;
    },
    useEffect: (fn: () => (() => void) | void, deps?: unknown[]) => {
      const idx = cursor++;
      const prev = effectSlots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effectSlots[idx] = { deps, cleanup: prev?.cleanup, fn };
        pendingEffects.push(idx);
      }
    },
  };

  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const body = { tagName: 'BODY' };
  const doc: { body: object; activeElement: object | null } = {
    body,
    activeElement: body,
  };

  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', {
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  });

  vi.resetModules();
  vi.doMock('react', async () => {
    const actual = await vi.importActual<typeof import('react')>('react');
    return {
      ...actual,
      default: { ...actual, ...hooks },
      ...hooks,
    };
  });

  try {
    const mod = await import('@/components/lesson/TutorStartersPanel');
    const mount = (initialProps: TutorStartersPanelProps) => {
      stateSlots = [];
      effectSlots = [];
      mounted = true;
      let currentProps = initialProps;
      let currentTree: AnyElement | null = null;

      const renderOnce = () => {
        cursor = 0;
        dirty = false;
        pendingEffects = [];
        currentTree = mod.TutorStartersPanel(currentProps) as AnyElement | null;
        for (const idx of pendingEffects) {
          const rec = effectSlots[idx];
          if (!rec) continue;
          if (typeof rec.cleanup === 'function') {
            rec.cleanup();
          }
          rec.cleanup = rec.fn();
        }
      };

      const flush = () => {
        for (let guard = 0; guard < 20 && dirty && mounted; guard += 1) {
          renderOnce();
        }
      };

      renderOnce();
      flush();

      return {
        tree: () => currentTree,
        rerender: (nextProps: TutorStartersPanelProps) => {
          currentProps = nextProps;
          renderOnce();
          flush();
        },
        flush: () => {
          if (dirty && mounted) flush();
        },
        unmount: () => {
          mounted = false;
          for (const rec of effectSlots) {
            if (rec && typeof rec.cleanup === 'function') {
              rec.cleanup();
              rec.cleanup = undefined;
            }
          }
        },
      };
    };

    const flushRaf = () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(16);
    };

    return await run({ Component: mod.TutorStartersPanel, mount, doc, flushRaf });
  } finally {
    vi.doUnmock('react');
    vi.resetModules();
    vi.unstubAllGlobals();
  }
}

describe('TutorStartersPanel state transitions and focus preservation', () => {
  it('toggles suggested questions open/closed without hijacking focus from the toggle button', async () => {
    await withPanelHarness(async ({ mount, doc }) => {
      const toggleNode = { tagName: 'BUTTON', id: 'toggle' };
      const composerFocus = vi.fn();
      const composerRef = {
        current: { focus: composerFocus } as unknown as HTMLTextAreaElement,
      };
      const inst = mount(
        makePanelProps({ hasAskedOnStep: true, composerRef })
      );
      try {
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeUndefined();
        const toggle = findByTestId(inst.tree(), 'tutor-starters-toggle');
        expect(toggle?.props['aria-expanded']).toBe(false);

        // Open starters
        doc.activeElement = toggleNode;
        (toggle!.props.onClick as () => void)();
        inst.flush();

        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeDefined();
        expect(findByTestId(inst.tree(), 'tutor-starters-toggle')?.props['aria-expanded']).toBe(
          true
        );

        // Collapse starters via toggle button -> focus stays on toggle button, composer is NOT focused
        doc.activeElement = toggleNode;
        (findByTestId(inst.tree(), 'tutor-starters-toggle')!.props.onClick as () => void)();
        inst.flush();

        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeUndefined();
        expect(findByTestId(inst.tree(), 'tutor-starters-toggle')?.props['aria-expanded']).toBe(
          false
        );
        expect(composerFocus).not.toHaveBeenCalled();
        expect(doc.activeElement).toBe(toggleNode);
      } finally {
        inst.unmount();
      }
    });
  });

  it('resets expandedOverride when stepKey changes or hasAskedOnStep transitions false -> true, and unfolds on rollback', async () => {
    await withPanelHarness(async ({ mount }) => {
      const props = makePanelProps({ stepKey: 'beat_1', hasAskedOnStep: true });
      const inst = mount(props);
      try {
        // Expand on step 1
        (findByTestId(inst.tree(), 'tutor-starters-toggle')!.props.onClick as () => void)();
        inst.flush();
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeDefined();

        // Navigate to step 2 where learner already asked -> resets override immediately (folded)
        inst.rerender({ ...props, stepKey: 'beat_2', hasAskedOnStep: true });
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeUndefined();

        // Expand on step 2, then simulate 503/429 optimistic rollback (true -> false) -> unfolds
        (findByTestId(inst.tree(), 'tutor-starters-toggle')!.props.onClick as () => void)();
        inst.flush();
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeDefined();

        inst.rerender({ ...props, stepKey: 'beat_2', hasAskedOnStep: false });
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeDefined();
        expect(findByTestId(inst.tree(), 'tutor-starters-toggle')).toBeUndefined();

        // Learner asks again (false -> true) -> resets override immediately (folded!)
        inst.rerender({ ...props, stepKey: 'beat_2', hasAskedOnStep: true });
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeUndefined();
        expect(findByTestId(inst.tree(), 'tutor-starters-toggle')?.props['aria-expanded']).toBe(
          false
        );
      } finally {
        inst.unmount();
      }
    });
  });

  it('calls onSelectStarter, moves focus to composerRef, and prevents focus from dropping to document.body', async () => {
    await withPanelHarness(async ({ mount, doc, flushRaf }) => {
      const onSelectStarter = vi.fn();
      const composerNode: { focus: ReturnType<typeof vi.fn> } = {
        focus: vi.fn(() => {
          doc.activeElement = composerNode;
        }),
      };
      const composerRef = {
        current: composerNode as unknown as HTMLTextAreaElement,
      };
      const props = makePanelProps({
        hasAskedOnStep: false,
        composerRef,
        onSelectStarter,
      });
      const inst = mount(props);
      try {
        const starter0 = findByTestId(inst.tree(), 'tutor-starter-0');
        expect(starter0).toBeDefined();

        // Trigger starter click (mouse or keyboard Enter/Space)
        (starter0!.props.onClick as () => void)();
        expect(onSelectStarter).toHaveBeenCalledWith(SAMPLE_STARTERS[0]);
        expect(composerNode.focus).toHaveBeenCalledTimes(1);
        expect(doc.activeElement).toBe(composerNode);

        // Even if the browser drops focus to document.body while starters unmount on fold,
        // useEffect + rAF immediately restore focus to composerRef.current
        doc.activeElement = doc.body;
        inst.rerender({ ...props, hasAskedOnStep: true });
        expect(findByTestId(inst.tree(), 'tutor-starters')).toBeUndefined();
        expect(doc.activeElement).toBe(composerNode);

        doc.activeElement = doc.body;
        flushRaf();
        expect(doc.activeElement).toBe(composerNode);
      } finally {
        inst.unmount();
      }
    });
  });

  it('rescues focus to composerRef if starters fold externally while focus was inside startersContainerRef', async () => {
    await withPanelHarness(async ({ mount, doc }) => {
      const starterNode = { tagName: 'BUTTON', id: 'starter-1' };
      const composerNode: { focus: ReturnType<typeof vi.fn> } = {
        focus: vi.fn(() => {
          doc.activeElement = composerNode;
        }),
      };
      const composerRef = {
        current: composerNode as unknown as HTMLTextAreaElement,
      };
      const props = makePanelProps({ hasAskedOnStep: false, composerRef });
      const inst = mount(props);
      try {
        const startersDiv = findByTestId(inst.tree(), 'tutor-starters');
        expect(startersDiv).toBeDefined();

        // Simulate learner focusing a starter button via Tab
        doc.activeElement = starterNode;
        (startersDiv!.props.onFocus as () => void)();

        // Simulate external fold unmounting starters and browser resetting activeElement to document.body
        doc.activeElement = doc.body;
        inst.rerender({ ...props, hasAskedOnStep: true });

        expect(composerNode.focus).toHaveBeenCalledTimes(1);
        expect(doc.activeElement).toBe(composerNode);
      } finally {
        inst.unmount();
      }
    });
  });
});
