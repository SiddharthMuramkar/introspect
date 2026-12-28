import type { UIMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addressWithoutLinkedStep,
  learnerMessageWasSaved,
  reconcileDrafts,
  requestLessonSession,
  requestLinkedStep,
  resolveSaveConflict,
  selectNewestSurfaces,
  type DraftBase,
} from '@/components/lesson/lesson-workspace-logic';
import type { StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';
import type { PersistedSurfaceDTO } from '@/lib/contracts';

const surface = (sha: string | null, state: Record<string, unknown>, revision = 1) =>
  ({
    surfaceId: 'stage_a',
    placement: 'stage',
    widgetKind: 'simulation_lab',
    catalogId: 'c',
    title: 'A',
    revision,
    authoredContentSha256: sha,
    state,
    createSurfaceMessage: {},
  }) as unknown as PersistedSurfaceDTO;

const stored = (sha: string | undefined): StoredSurfaceDraft => ({
  learnerId: 'l',
  sessionId: 's',
  surfaceId: 'stage_a',
  baseRevision: 1,
  baseState: { notes: '' },
  patch: { notes: 'mine' },
  dirty: true,
  updatedAt: '2026-12-25T00:00:00Z',
  authoredContentSha256: sha,
});

const reconcile = (overrides: Partial<Parameters<typeof reconcileDrafts>[0]>) =>
  reconcileDrafts({
    surfaces: [surface('new', { notes: '' }, 4)],
    overlay: {},
    bases: {},
    readStored: () => null,
    failedSurfaceIds: new Set(),
    ...overrides,
  });

afterEach(() => vi.unstubAllGlobals());

describe('requestLessonSession', () => {
  it('uses the given method on the same origin and survives a body that is not JSON', async () => {
    const fetchMock = vi.fn(async () => new Response('<html>', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestLessonSession('topic-1-1-lesson-1', 'POST')).resolves.toEqual({
      status: 502,
      body: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/lesson/session?lessonId=topic-1-1-lesson-1',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    );
  });
});

describe('requestLinkedStep', () => {
  const reply = (status: number, body: unknown) => () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const run = async (...answers: Array<() => Promise<Response>>) => {
    const fetchMock = vi.fn(() => answers.shift()!());
    vi.stubGlobal('fetch', fetchMock);
    return { outcome: await requestLinkedStep('s', 2, 0), calls: fetchMock.mock.calls.length };
  };

  it('tries once more after a dropped connection or a server error', async () => {
    const ok = reply(200, { lessonView: 'step' });
    const moved = { kind: 'moved', body: { lessonView: 'step' } };
    expect(await run(() => Promise.reject(new TypeError('offline')), ok)).toEqual({
      outcome: moved,
      calls: 2,
    });
    expect(await run(reply(500, {}), ok)).toEqual({ outcome: moved, calls: 2 });
    expect(await run(reply(500, {}), reply(503, {}))).toEqual({
      outcome: { kind: 'failed' },
      calls: 2,
    });
    expect(await run(reply(404, {}))).toEqual({ outcome: { kind: 'failed' }, calls: 1 });
  });

  it('passes on the running assessment when it locks the Lesson', async () => {
    const body = { error: 'assessment_lock_active', attemptId: 'att_1' };
    expect(await run(reply(403, body))).toEqual({ outcome: { kind: 'locked', body }, calls: 1 });
  });
});

describe('addressWithoutLinkedStep', () => {
  it('removes only the linked step, and only on this Lesson', () => {
    const at = (pathname: string, search: string) => ({ pathname, search, hash: '#x' });
    expect(addressWithoutLinkedStep('l1', at('/lessons/l1', '?beat=b&step=2&keep=1'))).toBe(
      '/lessons/l1?keep=1#x'
    );
    expect(addressWithoutLinkedStep('l1', at('/lessons/l1', '?keep=1'))).toBeNull();
    expect(addressWithoutLinkedStep('l1', at('/lessons/l2', '?beat=b'))).toBeNull();
  });
});

describe('reconcileDrafts', () => {
  it('restores a stored draft with the base it was made against', () => {
    const result = reconcile({ readStored: () => stored('new') });
    expect(result.overlay).toEqual({ stage_a: { notes: 'mine' } });
    expect(result.bases.stage_a).toMatchObject({ revision: 1, authoredContentSha256: 'new' });
    expect(result.discarded).toEqual([]);
  });

  it('keeps a stored draft that has no content hash', () => {
    expect(reconcile({ readStored: () => stored(undefined) }).overlay).toHaveProperty('stage_a');
  });

  it('drops stored and in-memory drafts made against replaced content', () => {
    const base: DraftBase = { revision: 1, state: { notes: '' }, authoredContentSha256: 'old' };
    for (const input of [
      { readStored: () => stored('old') },
      { overlay: { stage_a: { notes: 'mine' } }, bases: { stage_a: base } },
    ]) {
      const result = reconcile(input);
      expect(result.overlay).toEqual({});
      expect(result.discarded).toEqual(['stage_a']);
      expect(result.contentReplaced).toBe(true);
      expect(result.bases.stage_a).toMatchObject({ revision: 4, authoredContentSha256: 'new' });
    }
  });

  it('keeps edits for a widget that only failed to load, and drops them when it is gone', () => {
    const base: DraftBase = { revision: 1, state: {}, authoredContentSha256: 'new' };
    const input = {
      surfaces: [],
      overlay: { stage_a: { notes: 'mine' } },
      bases: { stage_a: base },
    };
    expect(reconcile({ ...input, failedSurfaceIds: new Set(['stage_a']) })).toMatchObject({
      overlay: input.overlay,
      bases: input.bases,
      discarded: [],
    });
    expect(reconcile(input)).toMatchObject({ overlay: {}, discarded: ['stage_a'] });
  });
});

describe('selectNewestSurfaces', () => {
  it('refuses to rewind a surface to an older revision unless authoredContentSha256 changed', () => {
    const currentRev5 = surface('sha_v1', { notes: 'rev5' }, 5);
    const staleRev4 = surface('sha_v1', { notes: 'rev4' }, 4);
    const newerRev6 = surface('sha_v1', { notes: 'rev6' }, 6);
    const replacedRev1 = surface('sha_v2', { notes: 'v2' }, 1);

    expect(selectNewestSurfaces([currentRev5], [staleRev4])).toEqual([currentRev5]);
    expect(
      selectNewestSurfaces([currentRev5], [staleRev4], {
        stage_a: { revision: 5, state: { notes: 'rev5' }, authoredContentSha256: 'sha_v1' },
      })
    ).toEqual([currentRev5]);
    expect(selectNewestSurfaces([currentRev5], [newerRev6])).toEqual([newerRev6]);
    expect(selectNewestSurfaces([currentRev5], [replacedRev1])).toEqual([replacedRev1]);
  });
});

describe('resolveSaveConflict', () => {
  const base: DraftBase = {
    revision: 1,
    state: { notes: '', other: 1 },
    authoredContentSha256: 'a',
  };
  const patch = { notes: 'mine' };
  const server = (state: Record<string, unknown>, sha = 'a'): DraftBase => ({
    revision: 2,
    state,
    authoredContentSha256: sha,
  });

  it('never merges into replaced content', () => {
    expect(
      resolveSaveConflict({ base, patch, server: server({ notes: '', other: 1 }, 'b') })
    ).toEqual({ kind: 'content-replaced' });
  });

  it('re-sends, finishes or asks, depending on what the server has', () => {
    expect(resolveSaveConflict({ base, patch, server: server({ notes: '', other: 2 }) })).toEqual({
      kind: 'resend',
      patch,
    });
    expect(
      resolveSaveConflict({ base, patch, server: server({ notes: 'mine', other: 2 }) })
    ).toEqual({ kind: 'already-saved' });
    expect(
      resolveSaveConflict({ base, patch, server: server({ notes: 'theirs', other: 1 }) })
    ).toMatchObject({ kind: 'conflict', conflicts: [{ path: 'notes', localValue: 'mine' }] });
  });

  it('never re-sends or asks about a selection on a check that was just answered', () => {
    const open: DraftBase = { revision: 1, state: { selectedOptionId: null } };
    const pick = { selectedOptionId: 'B' };
    const tried = { selectedOptionId: null, firstAttempt: { selectedOptionId: 'B' } };
    const graded = { selectedOptionId: 'A', grading: { isCorrect: false } };
    for (const state of [tried, graded]) {
      expect(resolveSaveConflict({ base: open, patch: pick, server: server(state) })).toEqual({
        kind: 'already-saved',
      });
    }
  });
});

describe('learnerMessageWasSaved', () => {
  const msg = (role: 'user' | 'assistant', text: string): UIMessage => ({
    id: `${role}-${text}`,
    role,
    parts: [{ type: 'text', text }],
  });

  it('counts repeats, so an older identical message is not taken for the new one', () => {
    const before = [msg('user', 'why?'), msg('assistant', 'because')];
    expect(learnerMessageWasSaved(before, before, 'why?')).toBe(false);
    expect(learnerMessageWasSaved(before, [...before, msg('user', 'why?')], 'why?')).toBe(true);
    expect(learnerMessageWasSaved(before, [...before, msg('assistant', 'new')], 'new')).toBe(false);
  });
});
