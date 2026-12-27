import { afterEach, describe, expect, it, vi } from 'vitest';
import * as catalogShared from '@/lib/a2ui/ccaf-catalog-shared';
import * as surfaceIds from '@/lib/a2ui/surface-ids';
import {
  TUTOR_REPLY_INTERRUPTED_MESSAGE,
  TutorStreamSilenceError,
  buildOrderedTutorTranscript,
  createSurfaceSaveSerializer,
  describeRequestError,
  extractAssessmentLockFrom403,
  extractDegradationNotice,
  readTutorStream,
  shouldApplyRevision,
} from '@/lib/a2ui/workspace-client';
import type { DataTurnStatusPayload, TurnSummaryDTO } from '@/lib/contracts';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

const encoder = new TextEncoder();

function streamOf(...chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

/** Delivers `chunks`, then fails the next read the way a dropped connection or an abort does. */
function streamThatFails(error: Error, ...chunks: string[]): ReadableStream<Uint8Array> {
  const queue = [...chunks];
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.error(error);
      else controller.enqueue(encoder.encode(next));
    },
  });
}

const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

const COMPLETED_STATUS: DataTurnStatusPayload = {
  turnId: 'turn_1',
  logicalTurnId: 'lt_1',
  generation: 1,
  status: 'completed',
  finishReason: 'stop',
  canRetry: false,
  inputTokens: 10,
  completionTokens: 5,
  cachedTokens: 0,
  compacted: false,
  compactionVersion: 0,
  resolvedNamespace: 'ns',
  stepCount: 1,
};
const statusFrame = frame({ type: 'data-turn-status', data: COMPLETED_STATUS, transient: true });

describe('readTutorStream (loading-F4)', () => {
  it('delivers text, citations, surfaces, and widget fallbacks in order and returns the turn status', async () => {
    const seen: unknown[] = [];
    const citation = { index: 1, chunkId: 'c1' };
    const surface = { surfaceId: 'stage_a', revision: 2 };
    const fallback = { widgetKind: 'concept_check', reason: 'x' };
    const result = await readTutorStream(
      streamOf(
        frame({ type: 'start' }),
        frame({ type: 'text-delta', id: 't', delta: 'Hel' }),
        frame({ type: 'data-citation', data: { citations: [citation] } }),
        frame({ type: 'text-delta', id: 't', delta: 'lo' }),
        frame({ type: 'data-a2ui', data: surface }),
        frame({ type: 'data-widget-fallback', data: fallback }),
        statusFrame,
        'data: [DONE]\n\n'
      ),
      {
        onText: (reply) => seen.push(reply),
        onCitations: (citations) => seen.push(citations),
        onSurface: (payload) => seen.push(payload),
        onWidgetFallback: (payload) => seen.push(payload),
      }
    );
    expect(seen).toEqual(['Hel', [citation], 'Hello', surface, fallback]);
    expect(result).toEqual({ turnStatus: COMPLETED_STATUS, errorText: null });
  });

  it('reads a final status frame that arrives without a trailing newline', async () => {
    const result = await readTutorStream(streamOf(statusFrame.trimEnd()));
    expect(result.turnStatus).toEqual(COMPLETED_STATUS);
  });

  it('survives chunk boundaries inside a frame, a character, and a CRLF', async () => {
    const bytes = encoder.encode(
      `data: ${JSON.stringify({ type: 'text-delta', delta: 'café 😀' })}\r\n\r\n${statusFrame.trimEnd()}`
    );
    const replies: string[] = [];
    const result = await readTutorStream(
      streamOf(...Array.from(bytes, (byte) => Uint8Array.of(byte))),
      { onText: (reply) => replies.push(reply) }
    );
    expect(replies).toEqual(['café 😀']);
    expect(result.turnStatus).toEqual(COMPLETED_STATUS);
  });

  it('reports a missing turn status when the stream just ends, and keeps a server error text', async () => {
    expect(await readTutorStream(streamOf(frame({ type: 'text-delta', delta: 'Half a' })))).toEqual({
      turnStatus: null,
      errorText: null,
    });
    expect(
      await readTutorStream(streamOf(frame({ type: 'error', errorText: 'Please try again.' })))
    ).toEqual({ turnStatus: null, errorText: 'Please try again.' });
  });

  it('skips malformed frames and a throwing handler without losing the turn status', async () => {
    const result = await readTutorStream(
      streamOf(
        'data: {"type":"text-del\n\n',
        ': comment\n\n',
        'data: null\n\n',
        'data: 42\n\n',
        frame({ type: 'data-turn-status' }),
        frame({ type: 'data-citation', data: {} }),
        frame({ type: 'data-a2ui', data: { surfaceId: 'stage_a' } }),
        statusFrame
      ),
      {
        onSurface: () => {
          throw new Error('render bug');
        },
      }
    );
    expect(result.turnStatus).toEqual(COMPLETED_STATUS);
  });

  it('rejects when the connection fails before the status, and not once the turn is saved', async () => {
    const dropped = new TypeError('network error');
    await expect(
      readTutorStream(streamThatFails(dropped, frame({ type: 'text-delta', delta: 'Hi' })))
    ).rejects.toBe(dropped);

    await expect(readTutorStream(streamThatFails(dropped, statusFrame))).resolves.toEqual({
      turnStatus: COMPLETED_STATUS,
      errorText: null,
    });
  });

  it('rejects with TutorStreamSilenceError when the stream goes silent for silenceTimeoutMs and resets timer on incoming chunks', async () => {
    // 1. Silent stream times out
    const silentStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame({ type: 'text-delta', delta: 'Half' })));
        // Never sends another chunk or closes
      },
    });
    const received: string[] = [];
    await expect(
      readTutorStream(
        silentStream,
        { onText: (t) => received.push(t) },
        { silenceTimeoutMs: 40 }
      )
    ).rejects.toBeInstanceOf(TutorStreamSilenceError);
    expect(received).toEqual(['Half']);

    // 2. Active stream sending chunks every 20ms survives a 60ms silence timeout
    const activeStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(frame({ type: 'text-delta', delta: 'One ' })));
        await new Promise((r) => setTimeout(r, 20));
        controller.enqueue(encoder.encode(frame({ type: 'text-delta', delta: 'two' })));
        await new Promise((r) => setTimeout(r, 20));
        controller.enqueue(encoder.encode(statusFrame));
        controller.close();
      },
    });
    const activeReplies: string[] = [];
    const activeRes = await readTutorStream(
      activeStream,
      { onText: (t) => activeReplies.push(t) },
      { silenceTimeoutMs: 60 }
    );
    expect(activeReplies).toEqual(['One ', 'One two']);
    expect(activeRes.turnStatus).toEqual(COMPLETED_STATUS);
  });
});

describe('Ticket #146 exact learner copy & ordered transcript builder', () => {
  it('uses exact #146 learner copy for TURN_LOCK_CONFLICT and interrupted connection', () => {
    expect(TUTOR_REPLY_INTERRUPTED_MESSAGE).toBe('The connection was interrupted.');
    expect(
      describeRequestError(
        { error: 'A tutor turn is already in progress for this learner.', code: 'TURN_LOCK_CONFLICT' },
        'fallback',
        409
      )
    ).toBe('The Tutor is already working on a reply. Wait for it to finish, then try again.');
  });

  it('places an active streaming or running reply ABOVE a later Step opener using anchorSeq', () => {
    const opener1 = {
      id: 'step_opener_beat_1_1',
      role: 'assistant' as const,
      parts: [{ type: 'text' as const, text: 'Step 1 opener' }],
    };
    const opener2 = {
      id: 'step_opener_beat_2_4',
      role: 'assistant' as const,
      parts: [{ type: 'text' as const, text: 'Step 2 opener' }],
    };
    const userQ = {
      id: 'usr_live_1',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'Explain Step 1' }],
    };

    const items = buildOrderedTutorTranscript({
      messages: [opener1, opener2],
      messageSeqs: { [opener1.id]: 1, [opener2.id]: 4 },
      liveTurn: {
        logicalTurnId: 'lt_1',
        userMessage: userQ,
        assistantText: 'PreToolUse runs before tools.',
        anchorSeq: 2,
      },
    });

    expect(items.map((item) => item.kind)).toEqual(['message', 'live', 'message']);
    expect(items[0].kind === 'message' && items[0].message.id).toBe(opener1.id);
    expect(items[1].kind === 'live' && items[1].assistantText).toBe('PreToolUse runs before tools.');
    expect(items[2].kind === 'message' && items[2].message.id).toBe(opener2.id);
  });

  it('deduplicates unfinished turns when retried live and marks canTryAgain only on the active latest retryable turn', () => {
    const makeUnfinished = (
      id: string,
      logicalTurnId: string,
      status: 'stopped' | 'failed',
      anchorSeq: number,
      text: string,
      partial?: string
    ): TurnSummaryDTO => ({
      id,
      sessionId: 'sess_1',
      logicalTurnId,
      generation: 1,
      status,
      leaseExpiresAt: '2026-12-27T00:00:00.000Z',
      finishReason: status === 'stopped' ? 'stopped' : 'error',
      inputTokens: null,
      completionTokens: null,
      cachedTokens: null,
      resolvedNamespace: 'ns',
      submissionId: null,
      userMessage: {
        id: `usr_${id}`,
        role: 'user',
        parts: [{ type: 'text', text }],
      },
      partialAssistantText: partial ?? null,
      anchorSeq,
      hasVisibleOutput: Boolean(partial),
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    });

    const stoppedEarly = makeUnfinished('t1', 'lt_early', 'stopped', 2, 'First question');
    const interrupted = makeUnfinished('t2', 'lt_interrupted', 'failed', 4, 'Second question', 'Cut off...');

    // 1. Both shown in seq order; only latestRetryableTurnId gets canTryAgain
    const items = buildOrderedTutorTranscript({
      messages: [],
      unfinishedTurns: [stoppedEarly, interrupted],
      latestRetryableTurnId: 't2',
    });
    expect(items.map((i) => i.kind)).toEqual(['unfinished', 'unfinished']);
    expect(items[0].kind === 'unfinished' && items[0].canTryAgain).toBe(false);
    expect(items[1].kind === 'unfinished' && items[1].canTryAgain).toBe(true);

    // 2. While retrying lt_interrupted live, the old failed turn is hidden (no duplicate question!)
    const retryingItems = buildOrderedTutorTranscript({
      messages: [],
      unfinishedTurns: [stoppedEarly, interrupted],
      latestRetryableTurnId: 't2',
      liveTurn: {
        logicalTurnId: 'lt_interrupted',
        userMessage: interrupted.userMessage!,
        assistantText: 'Fresh complete reply',
        anchorSeq: 4,
      },
    });
    expect(retryingItems.map((i) => i.kind)).toEqual(['unfinished', 'live']);
    expect(retryingItems[1].kind === 'live' && retryingItems[1].logicalTurnId).toBe('lt_interrupted');
  });
});

describe('response helpers', () => {
  it('accepts every degradation mode, including the guest limit the Debrief list lacked', () => {
    const modes: Record<DependencyDegradationMode, true> = {
      lithosai_unavailable: true,
      quota_exceeded: true,
      guest_limit_reached: true,
      spend_cap_reached: true,
      answer_disclosure_paused: true,
      pinecone_unavailable: true,
      pinecone_ru_capped: true,
      neon_unavailable: true,
      auth_provider_unavailable: true,
    };
    for (const mode of Object.keys(modes)) {
      expect(
        extractDegradationNotice({ degradationMode: mode, error: 'Paused.', retryAfterSeconds: 15 })
      ).toEqual({ mode, message: 'Paused.', retryAfterSeconds: 15 });
    }
  });

  it('ignores bodies that are not a degradation payload and drops unusable fields', () => {
    for (const body of [null, 'x', [], {}, { degradationMode: 'constructor' }, { error: 'x' }]) {
      expect(extractDegradationNotice(body)).toBeNull();
    }
    expect(
      extractDegradationNotice({
        degradationMode: 'neon_unavailable',
        error: { code: 'x' },
        retryAfterSeconds: Number.NaN,
      })
    ).toEqual({ mode: 'neon_unavailable', message: null, retryAfterSeconds: null });
  });

  it('extracts the active assessment from a 403 lock body only', () => {
    const body = {
      error: 'assessment_lock_active',
      attemptId: 'att_1',
      formId: 'mock-1',
      formKind: 'mock_exam',
      topicId: null,
      title: 'Mock Exam 1',
      resumeUrl: '/attempts/att_1',
    };
    expect(extractAssessmentLockFrom403(body)).toEqual({
      attemptId: 'att_1',
      formId: 'mock-1',
      formKind: 'mock_exam',
      topicId: null,
      title: 'Mock Exam 1',
      resumeUrl: '/attempts/att_1',
      startedAt: expect.any(String),
      expiresAt: null,
      remainingSeconds: null,
    });
    expect(extractAssessmentLockFrom403({ ...body, error: 'forbidden' })).toBeNull();
    expect(extractAssessmentLockFrom403({ ...body, attemptId: undefined })).toBeNull();
    expect(extractAssessmentLockFrom403(null)).toBeNull();
  });

  it('never shows a machine code or an object as error text', () => {
    const fallback = 'Tutor reply failed.';
    // Known codes, in `code` or in `error`, get their own text even next to a developer message.
    for (const body of [
      { error: 'assessment_lock_active', message: 'internal wording' },
      { error: 'surface_stale_conflict' },
      { error: 'submission_payload_mismatch', message: 'submissionId "cc_sub_1" was already…' },
      { error: 'A tutor turn is already in progress for this learner.', code: 'TURN_LOCK_CONFLICT' },
      { error: 'logical Tutor turn', code: 'SUBMISSION_ALREADY_LINKED' },
    ]) {
      const text = describeRequestError(body, fallback, 409);
      expect(text).not.toBe(fallback);
      expect(text).not.toMatch(/_|logical|submissionId|internal wording/);
      expect(checkLearnerStringForBannedTerms({ text, followedByInterpolation: false })).toEqual([]);
    }
    expect(describeRequestError({ error: 'some_new_code' }, fallback)).toBe(fallback);
    expect(describeRequestError({ error: 'constructor' }, fallback)).toBe('constructor');
    expect(describeRequestError({ error: { code: 'x', message: 'Blocked.' } }, fallback)).toBe(
      'Blocked.'
    );
    expect(describeRequestError({ error: 'Failed to load lesson session' }, fallback)).toBe(
      'Failed to load lesson session'
    );
    expect(describeRequestError(null, fallback, 429)).toMatch(/too many requests/i);
    expect(describeRequestError(null, fallback, 500)).toBe(fallback);
    expect(
      checkLearnerStringForBannedTerms({
        text: TUTOR_REPLY_INTERRUPTED_MESSAGE,
        followedByInterpolation: false,
      })
    ).toEqual([]);
  });
});

describe('shouldApplyRevision (races-F6)', () => {
  it('applies the first, the same, and newer revisions, and ignores older ones', () => {
    expect(shouldApplyRevision(undefined, 1)).toBe(true);
    expect(shouldApplyRevision(null, 1)).toBe(true);
    expect(shouldApplyRevision(3, 3)).toBe(true);
    expect(shouldApplyRevision(3, 4)).toBe(true);
    expect(shouldApplyRevision(3, 2)).toBe(false);
  });
});

describe('createSurfaceSaveSerializer (races-F6)', () => {
  function deferred() {
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('keeps one save in flight and runs one follow-up with the latest request', async () => {
    const saves = createSurfaceSaveSerializer();
    const first = deferred();
    const started: string[] = [];
    const save = (label: string, until?: Promise<void>) => async () => {
      started.push(label);
      await until;
    };

    const a = saves.request('s1', save('v1', first.promise), 1);
    expect(started).toEqual(['v1']); // starts synchronously, so its fetch is sent before unload
    const b = saves.request('s1', save('v2'), 2);
    const c = saves.request('s1', save('v3'), 3);
    await flushMicrotasks();
    expect(started).toEqual(['v1']);

    first.resolve();
    await Promise.all([a, b, c]);
    expect(started).toEqual(['v1', 'v3']);
    expect(saves.isSaving('s1')).toBe(false);
  });

  it('does not send the version already in flight a second time, and settles with it', async () => {
    const saves = createSurfaceSaveSerializer();
    const first = deferred();
    const duplicate = vi.fn(async () => {});
    let duplicateSettled = false;

    const a = saves.request('s1', () => first.promise, 1);
    const b = saves.request('s1', duplicate, 1).then(() => {
      duplicateSettled = true;
    });
    await flushMicrotasks();
    expect(duplicateSettled).toBe(false);

    first.resolve();
    await Promise.all([a, b]);
    await flushMicrotasks();
    expect(duplicate).not.toHaveBeenCalled();
  });

  it('never treats a request without a version as a duplicate', async () => {
    const saves = createSurfaceSaveSerializer();
    const first = deferred();
    const keepMyEdit = vi.fn(async () => {});
    const a = saves.request('s1', () => first.promise);
    const b = saves.request('s1', keepMyEdit);
    first.resolve();
    await Promise.all([a, b]);
    expect(keepMyEdit).toHaveBeenCalledTimes(1);
  });

  it('saves different surfaces at the same time and reports what is in flight', async () => {
    const saves = createSurfaceSaveSerializer();
    const first = deferred();
    const a = saves.request('s1', () => first.promise, 7);
    expect(saves.isSaving('s1')).toBe(true);
    expect(saves.isSaving('s1', 7)).toBe(true);
    expect(saves.isSaving('s1', 8)).toBe(false);
    expect(saves.isSaving('s2')).toBe(false);

    const other = vi.fn(async () => {});
    await saves.request('s2', other, 1);
    expect(other).toHaveBeenCalledTimes(1);

    first.resolve();
    await a;
    expect(saves.isSaving('s1', 7)).toBe(false);
  });

  it('queues again while a follow-up runs, and reports the follow-up version', async () => {
    const saves = createSurfaceSaveSerializer();
    const gates = [deferred(), deferred()];
    const started: number[] = [];
    const save = (version: number) => async () => {
      started.push(version);
      await gates[version - 1]?.promise;
    };
    void saves.request('s1', save(1), 1);
    void saves.request('s1', save(2), 2);
    gates[0].resolve();
    await flushMicrotasks();
    expect(saves.isSaving('s1', 2)).toBe(true);
    const last = saves.request('s1', save(3), 3);
    await flushMicrotasks();
    expect(started).toEqual([1, 2]);
    gates[1].resolve();
    await last;
    expect(started).toEqual([1, 2, 3]);
  });

  it('runs the follow-up after a failed save and rejects only the caller of the failed one', async () => {
    const saves = createSurfaceSaveSerializer();
    const first = deferred();
    const followUp = vi.fn(async () => {});
    const a = saves.request('s1', () => first.promise, 1);
    const b = saves.request('s1', followUp, 2);
    first.reject(new Error('offline'));
    await expect(a).rejects.toThrow('offline');
    await expect(b).resolves.toBeUndefined();
    expect(followUp).toHaveBeenCalledTimes(1);

    // The failed version can be sent again.
    const retry = vi.fn(async () => {});
    await saves.request('s1', retry, 1);
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe('surface-ids (bundle-F1)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('zod');
    vi.doUnmock('@a2ui/web_core/v1_0');
    vi.resetModules();
  });

  it('matches the catalog module on every shared id helper', () => {
    // Ids with nothing usable in them get a time-based suffix.
    vi.useFakeTimers({ now: new Date('2026-07-01T10:00:00.000Z') });
    expect(surfaceIds.CCAF_CATALOG_ID).toBe(catalogShared.CCAF_CATALOG_ID);
    for (const id of [
      '',
      'stage_a',
      ' stage_a ',
      'inline_check-1',
      '1abc',
      '_x',
      'café',
      'a b',
      '日本',
      '@index',
      'a·b',
      'asset_d1_t2_l2_isolation_check',
      `stage_${'x'.repeat(80)}`,
    ]) {
      expect(surfaceIds.isValidUax31Identifier(id), id).toBe(
        catalogShared.isValidUax31Identifier(id)
      );
      expect(surfaceIds.makeStageSurfaceId(id)).toBe(catalogShared.makeStageSurfaceId(id));
      expect(surfaceIds.makeInlineSurfaceId(id)).toBe(catalogShared.makeInlineSurfaceId(id));
      expect(surfaceIds.makeUax31Id('chk', id)).toBe(catalogShared.makeUax31Id('chk', id));
    }
    expect(() => surfaceIds.assertValidUax31Identifier('a-b', 'surfaceId')).toThrow(
      'Invalid UAX #31 surfaceId: "a-b"'
    );
  });

  it('lets the workspace helpers load without zod or the A2UI runtime', async () => {
    vi.resetModules();
    const refuse = (name: string) => () => {
      throw new Error(`${name} must not load with the workspace helpers`);
    };
    vi.doMock('zod', refuse('zod'));
    vi.doMock('@a2ui/web_core/v1_0', refuse('@a2ui/web_core'));

    await expect(import('@/lib/a2ui/ccaf-catalog-shared')).rejects.toThrow();
    for (const load of [
      () => import('@/lib/a2ui/surface-ids'),
      () => import('@/lib/a2ui/client-surface-utils'),
      () => import('@/lib/a2ui/draft-sync'),
      () => import('@/lib/a2ui/workspace-client'),
    ]) {
      await expect(load()).resolves.toBeTruthy();
    }
  });
});
