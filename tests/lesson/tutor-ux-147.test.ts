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
import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ArchitectureDiagramView } from '@/components/a2ui/widgets/ArchitectureDiagram';
import { compileArchitectureDiagramSurface } from '@/lib/a2ui/server-compiler';
import { describeRequestError, readTutorStream } from '@/lib/a2ui/workspace-client';
import { sanitizeMessageForPersistence } from '@/lib/ai/compaction';
import {
  MAX_USER_MESSAGE_CHARS,
  TUTOR_MESSAGE_TOO_LONG_MESSAGE,
  isUserMessageWithinLimit,
} from '@/lib/tutor/message-limits';
import {
  clearComposerDraft,
  decidePreparedPromptUpdate,
  makeDebriefComposerDraftKey,
  makeDebriefFocusStorageKey,
  makeLessonComposerDraftKey,
  readComposerDraft,
  readDebriefFocus,
  urlWithDebriefFocusItem,
  writeComposerDraft,
  writeDebriefFocus,
} from '@/lib/tutor/composer-storage';
import {
  computeMinimalRevealScrollTop,
  computeNextTutorPinnedState,
  computeScrollTopToTopOfTarget,
  isScrolledNearEnd,
  revealElements,
} from '@/lib/tutor/scroll-helpers';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('Ticket #147 Tutor UX helpers and contracts', () => {
  describe('Message length limits', () => {
    it('allows 24,000 plain letters and rejects 24,001 plain letters with the exact notice', () => {
      expect(MAX_USER_MESSAGE_CHARS).toBe(24_000);
      expect(TUTOR_MESSAGE_TOO_LONG_MESSAGE).toBe(
        'That message is too long. Shorten it to about 20,000 characters, then try again.'
      );
      expect(isUserMessageWithinLimit('a'.repeat(24_000))).toBe(true);
      expect(isUserMessageWithinLimit('a'.repeat(24_001))).toBe(false);
    });

    it('allows 20,000 letters with ordinary line breaks and enforces UTF-8 and JSON byte limits', () => {
      // 20,000 letters with a newline every 50 letters (400 line breaks -> 20,400 chars, 20,802 JSON bytes)
      const lines = Array.from({ length: 400 }, () => 'a'.repeat(50)).join('\n');
      expect(lines.replace(/\n/g, '').length).toBe(20_000);
      expect(isUserMessageWithinLimit(lines)).toBe(true);

      // Accented 2-byte UTF-8 letters over 24,000 UTF-8 bytes fail even when char count is <= 24,000
      expect(isUserMessageWithinLimit('é'.repeat(12_001))).toBe(false);
      // Extreme JSON escaping pushing past 26,000 JSON bytes fails
      expect(isUserMessageWithinLimit('"'.repeat(13_000))).toBe(false);
    });

    it('maps MESSAGE_TOO_LONG and PAYLOAD_TOO_LARGE to the exact learner-facing notice', () => {
      expect(describeRequestError({ code: 'MESSAGE_TOO_LONG' }, 'fallback', 400)).toBe(
        TUTOR_MESSAGE_TOO_LONG_MESSAGE
      );
      expect(describeRequestError({ code: 'PAYLOAD_TOO_LARGE' }, 'fallback', 413)).toBe(
        TUTOR_MESSAGE_TOO_LONG_MESSAGE
      );
    });
  });

  describe('Composer draft & Debrief focus persistence', () => {
    it('stores separate drafts per Lesson and per Debrief page under introspect: prefix', () => {
      const storage = new MemoryStorage();
      const keyLesson1 = makeLessonComposerDraftKey('lrn_1', 'topic-1-1-lesson-1');
      const keyLesson2 = makeLessonComposerDraftKey('lrn_1', 'topic-2-1-lesson-1');
      const keyDebrief1 = makeDebriefComposerDraftKey('lrn_1', 'att_1');
      const keyDebrief2 = makeDebriefComposerDraftKey('lrn_1', 'att_2');

      expect(keyLesson1.startsWith('introspect:')).toBe(true);
      expect(keyDebrief1.startsWith('introspect:')).toBe(true);
      expect(makeDebriefFocusStorageKey('lrn_1', 'att_1').startsWith('introspect:')).toBe(true);

      writeComposerDraft(keyLesson1, 'Lesson 1 draft', storage);
      writeComposerDraft(keyLesson2, 'Lesson 2 draft', storage);
      writeComposerDraft(keyDebrief1, 'Debrief 1 draft', storage);

      expect(readComposerDraft(keyLesson1, storage)).toBe('Lesson 1 draft');
      expect(readComposerDraft(keyLesson2, storage)).toBe('Lesson 2 draft');
      expect(readComposerDraft(keyDebrief1, storage)).toBe('Debrief 1 draft');
      expect(readComposerDraft(keyDebrief2, storage)).toBeNull();

      clearComposerDraft(keyLesson1, storage);
      expect(readComposerDraft(keyLesson1, storage)).toBeNull();
      expect(readComposerDraft(keyLesson2, storage)).toBe('Lesson 2 draft');
    });

    it('replaces composer text with prepared prompt ONLY when empty or unmodified prepared text', () => {
      expect(
        decidePreparedPromptUpdate({
          currentText: '',
          isPrepared: false,
          nextPreparedPrompt: 'Walk me through Question 3',
        })
      ).toEqual({ text: 'Walk me through Question 3', isPrepared: true, replaced: true });

      expect(
        decidePreparedPromptUpdate({
          currentText: 'Walk me through Question 3',
          isPrepared: true,
          nextPreparedPrompt: 'Walk me through Question 7',
        })
      ).toEqual({ text: 'Walk me through Question 7', isPrepared: true, replaced: true });

      expect(
        decidePreparedPromptUpdate({
          currentText: 'My own question about retries',
          isPrepared: false,
          nextPreparedPrompt: 'Walk me through Question 7',
        })
      ).toEqual({ text: 'My own question about retries', isPrepared: false, replaced: false });
    });

    it('persists last chosen Debrief focused question or explicit closed state and syncs URL', () => {
      const storage = new MemoryStorage();
      const focusKey = makeDebriefFocusStorageKey('lrn_1', 'att_1');

      expect(readDebriefFocus(focusKey, storage)).toBeUndefined();

      writeDebriefFocus(focusKey, { itemPosition: 6 }, storage);
      expect(readDebriefFocus(focusKey, storage)?.itemPosition).toBe(6);

      writeDebriefFocus(focusKey, { itemPosition: null }, storage);
      expect(readDebriefFocus(focusKey, storage)?.itemPosition).toBeNull();

      expect(urlWithDebriefFocusItem('/attempts/att_1/debrief?focusItem=2&foo=1', 6)).toBe(
        '/attempts/att_1/debrief?focusItem=6&foo=1'
      );
      expect(urlWithDebriefFocusItem('/attempts/att_1/debrief?focusItem=2', null)).toBe(
        '/attempts/att_1/debrief'
      );
    });
  });

  describe('Scroll helpers (sticky Tutor, new view top scroll, diagram minimal reveal)', () => {
    it('detects pinned vs scrolled-up Tutor scroll positions cleanly', () => {
      expect(
        isScrolledNearEnd({
          scrollTop: 500,
          scrollHeight: 1000,
          clientHeight: 484,
          endBottomOffsetFromContainerBottom: 0,
        })
      ).toBe(true);

      expect(
        isScrolledNearEnd({
          scrollTop: 200,
          scrollHeight: 1000,
          clientHeight: 484,
          endBottomOffsetFromContainerBottom: 300,
        })
      ).toBe(false);

      // Re-engages when scrolled back near the end
      expect(
        isScrolledNearEnd({
          scrollTop: 510,
          scrollHeight: 1000,
          clientHeight: 484,
          endBottomOffsetFromContainerBottom: -10,
        })
      ).toBe(true);
    });

    it('scrolls new view to top of container and clamps to maxScrollTop without adding empty space', () => {
      // Plenty of content below: puts target 12px below top of container
      expect(
        computeScrollTopToTopOfTarget({
          scrollTop: 100,
          scrollHeight: 2000,
          clientHeight: 700,
          containerTop: 50,
          targetTop: 950,
          topPaddingPx: 12,
        })
      ).toBe(988);

      // Short content below: clamps at maxScrollTop (1200 - 700 = 500)
      expect(
        computeScrollTopToTopOfTarget({
          scrollTop: 0,
          scrollHeight: 1200,
          clientHeight: 700,
          containerTop: 50,
          targetTop: 950,
          topPaddingPx: 12,
        })
      ).toBe(500);
    });

    it('diagram minimal reveal returns null when explanation is already visible and scrolls minimally when below fold', () => {
      // Already fully visible -> do not move at all
      expect(
        computeMinimalRevealScrollTop({
          scrollTop: 120,
          scrollHeight: 1400,
          clientHeight: 700,
          viewTop: 52,
          viewBottom: 752,
          targetTop: 580,
          targetBottom: 700,
          marginPx: 12,
        })
      ).toBeNull();

      // Clipped 80px below bottom -> scroll down just 80 + 12 = 92px
      expect(
        computeMinimalRevealScrollTop({
          scrollTop: 120,
          scrollHeight: 1400,
          clientHeight: 700,
          viewTop: 52,
          viewBottom: 752,
          targetTop: 712,
          targetBottom: 832,
          marginPx: 12,
        })
      ).toBe(212);

      // Clipped above top -> scroll up minimally
      expect(
        computeMinimalRevealScrollTop({
          scrollTop: 300,
          scrollHeight: 1400,
          clientHeight: 700,
          viewTop: 52,
          viewBottom: 752,
          targetTop: 20,
          targetBottom: 140,
          marginPx: 12,
        })
      ).toBe(256);
    });

    it('keeps auto-follow pinned on downward/stationary scroll events after rapid DOM growth, unpins on upward scroll, and re-pins at bottom', () => {
      // Async scroll event from an earlier downward auto-follow firing right after React appended a new step opener -> stay pinned
      expect(
        computeNextTutorPinnedState({
          wasPinned: true,
          prevScrollTop: 260,
          scrollTop: 400,
          nearEnd: false,
        })
      ).toBe(true);

      // Stationary scrollTop when layout grew underneath without learner scrolling up -> stay pinned
      expect(
        computeNextTutorPinnedState({
          wasPinned: true,
          prevScrollTop: 400,
          scrollTop: 400,
          nearEnd: false,
        })
      ).toBe(true);

      // Learner explicitly scrolls up -> unpin immediately
      expect(
        computeNextTutorPinnedState({
          wasPinned: true,
          prevScrollTop: 400,
          scrollTop: 320,
          nearEnd: false,
        })
      ).toBe(false);

      // Learner scrolls down partway while unpinned -> stay unpinned
      expect(
        computeNextTutorPinnedState({
          wasPinned: false,
          prevScrollTop: 320,
          scrollTop: 370,
          nearEnd: false,
        })
      ).toBe(false);

      // Learner scrolls back to bottom -> re-pin immediately
      expect(
        computeNextTutorPinnedState({
          wasPinned: false,
          prevScrollTop: 370,
          scrollTop: 520,
          nearEnd: true,
        })
      ).toBe(true);
    });

    it('revealElements ignores detached elements so zero-rects never trigger spurious scrolling', () => {
      const prevDoc = globalThis.document;
      const prevWin = globalThis.window;
      let scrolledTo: number | null = null;
      let rectReads = 0;

      const fakeDoc = {
        scrollingElement: { scrollHeight: 2000 },
      };
      const fakeWin = {
        scrollY: 300,
        innerHeight: 700,
        getComputedStyle: () => ({ overflowY: 'visible' }),
        scrollTo: (opts: { top?: number }) => {
          if (typeof opts?.top === 'number') scrolledTo = opts.top;
        },
      };
      (globalThis as unknown as { document: unknown }).document = fakeDoc;
      (globalThis as unknown as { window: unknown }).window = fakeWin;
      try {
        const detached = {
          isConnected: false,
          parentElement: null,
          getBoundingClientRect: () => {
            rectReads += 1;
            return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
          },
        } as unknown as HTMLElement;

        revealElements([detached, null]);
        expect(rectReads).toBe(0);
        expect(scrolledTo).toBeNull();

        const connected = {
          isConnected: true,
          parentElement: null,
          getBoundingClientRect: () => {
            rectReads += 1;
            return { top: 680, bottom: 780, left: 0, right: 600, width: 600, height: 100 };
          },
        } as unknown as HTMLElement;

        revealElements([detached, connected]);
        expect(rectReads).toBe(1);
        expect(scrolledTo).toBe(392);
      } finally {
        (globalThis as unknown as { document: unknown }).document = prevDoc;
        (globalThis as unknown as { window: unknown }).window = prevWin;
      }
    });
  });

  describe('New-view message metadata and stream parsing', () => {
    it('preserves data-new-view parts on persisted assistant messages and strips them on user messages', () => {
      const assistantMsg = {
        id: 'asst_1',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'Here is another way to view this flow.' },
          {
            type: 'data-new-view',
            data: { surfaceId: 'stage_arch_2', beatIndex: 1, beatId: 'beat_2' },
          },
        ],
      } as unknown as UIMessage;

      const savedAssistant = sanitizeMessageForPersistence(assistantMsg);
      expect(savedAssistant?.parts).toHaveLength(2);
      expect(savedAssistant?.parts[1]).toEqual({
        type: 'data-new-view',
        data: { surfaceId: 'stage_arch_2', beatIndex: 1, beatId: 'beat_2' },
      });

      const forgedUserMsg = {
        id: 'usr_1',
        role: 'user',
        parts: [
          { type: 'text', text: 'Hello' },
          {
            type: 'data-new-view',
            data: { surfaceId: 'stage_arch_2', beatIndex: 1, beatId: 'beat_2' },
          },
        ],
      } as unknown as UIMessage;

      const savedUser = sanitizeMessageForPersistence(forgedUserMsg);
      expect(savedUser?.parts).toEqual([{ type: 'text', text: 'Hello' }]);
    });

    it('reads data-new-view frames from the Tutor SSE stream', async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"data-new-view","data":{"surfaceId":"stage_diag_extra","beatIndex":0,"beatId":"beat_1"}}\n\n'
            )
          );
          controller.enqueue(
            encoder.encode('data: {"type":"text-delta","delta":"Look at this diagram."}\n\n')
          );
          controller.enqueue(
            encoder.encode(
              'data: {"type":"data-turn-status","data":{"turnId":"t1","logicalTurnId":"lt1","generation":1,"status":"completed","finishReason":"stop","canRetry":false,"inputTokens":10,"completionTokens":10,"cachedTokens":0,"compacted":false,"compactionVersion":0,"resolvedNamespace":"ns","stepCount":1}}\n\n'
            )
          );
          controller.close();
        },
      });

      const received: unknown[] = [];
      await readTutorStream(body, {
        onNewView: (payload) => received.push(payload),
      });
      expect(received).toEqual([
        { surfaceId: 'stage_diag_extra', beatIndex: 0, beatId: 'beat_1' },
      ]);
    });
  });

  describe('ArchitectureDiagram screen-reader live region', () => {
    it('renders a polite screen-reader status region for box explanations', () => {
      const compiled = compileArchitectureDiagramSurface({
        surfaceId: 'stage_arch_a11y',
        title: 'Loop flow',
        layout: 'dag_tb',
        nodes: [
          { id: 'n1', label: 'Model', role: 'agent', detail: 'Chooses tools or stops.' },
          { id: 'n2', label: 'Tool', role: 'tool', detail: 'Runs code and returns result.' },
        ],
        edges: [{ from: 'n1', to: 'n2', label: 'tool_use', kind: 'data' }],
      });

      const processor = new MessageProcessor<ComponentApi>(
        [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
        () => {},
        { version: '1.0', reportErrorsOnly: true }
      );
      try {
        processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
        const model = processor.getSurface(compiled.surfaceId)!;
        const ctx = new ComponentContext(model, 'root');
        const html = renderToStaticMarkup(
          React.createElement(
            WidgetCallbacksContext.Provider,
            {
              value: {
                onDraftChange: () => {},
                onRunSimulation: () => {},
                onSubmitConceptCheck: () => {},
                onTriggerCheckpoint: () => {},
                isTutorStreaming: false,
              },
            },
            React.createElement(ArchitectureDiagramView, { context: ctx })
          )
        );
        expect(html).toContain('data-testid="architecture-inspector-live"');
        expect(html).toContain('aria-live="polite"');
      } finally {
        processor.dispose();
      }
    });
  });
});
