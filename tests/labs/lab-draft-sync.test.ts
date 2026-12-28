import { describe, expect, it } from 'vitest';
import {
  reconcileDrafts,
  resolveSaveConflict,
  type DraftBase,
} from '@/components/lesson/lesson-workspace-logic';
import { decideStoredDraft, type StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';
import type { PersistedSurfaceDTO } from '@/lib/contracts';

function makeLabSurface(
  state: Record<string, unknown>,
  revision: number,
  sha = 'sha_lab'
): PersistedSurfaceDTO {
  return {
    surfaceId: 'stage_what_if_1',
    placement: 'stage',
    widgetKind: 'what_if_lab',
    catalogId: 'ccaf',
    title: 'What-if test',
    revision,
    authoredContentSha256: sha,
    state,
    createSurfaceMessage: {},
  } as unknown as PersistedSurfaceDTO;
}

describe('Lab draft sync across lost-reply RPCs and reloads (#138, #162, #163)', () => {
  const baseState = {
    lab: { form: 'guess_and_run', actionCount: 0, lastSubmissionId: null, screen: {} },
    labDraft: { settings: { limit: '3', at_limit: 'return' }, guess: null },
    completed: false,
  };

  const serverAfterRunState = {
    lab: { form: 'guess_and_run', actionCount: 1, lastSubmissionId: 'lab_run_1', screen: {} },
    labDraft: { settings: { limit: '3', at_limit: 'return' }, guess: null },
    completed: false,
  };

  const serverAfterResetState = {
    lab: { form: 'guess_and_run', actionCount: 2, lastSubmissionId: 'lab_reset_2', screen: {} },
    labDraft: { settings: { limit: '3', at_limit: 'return' }, guess: null },
    completed: false,
  };

  it('drops a stale labDraft when the server moved to a newer actionCount (prevents guess resurrection)', () => {
    const guessPatch = { labDraft: { guess: 'all' } };
    expect(
      decideStoredDraft(
        { dirty: true, patch: guessPatch, authoredContentSha256: 'sha_lab', baseState },
        { state: serverAfterRunState, authoredContentSha256: 'sha_lab' }
      )
    ).toBe('adopt-server');

    const base: DraftBase = { revision: 1, state: baseState, authoredContentSha256: 'sha_lab' };
    const server: DraftBase = {
      revision: 2,
      state: serverAfterRunState,
      authoredContentSha256: 'sha_lab',
    };
    expect(resolveSaveConflict({ base, patch: guessPatch, server })).toEqual({
      kind: 'already-saved',
    });
  });

  it('drops a stale settings labDraft after a committed Reset (prevents undoing Reset on 409 or reload)', () => {
    const settingsPatch = { labDraft: { settings: { limit: '10' } } };
    const beforeResetBase: DraftBase = {
      revision: 2,
      state: serverAfterRunState,
      authoredContentSha256: 'sha_lab',
    };
    const afterResetServer: DraftBase = {
      revision: 3,
      state: serverAfterResetState,
      authoredContentSha256: 'sha_lab',
    };

    expect(resolveSaveConflict({ base: beforeResetBase, patch: settingsPatch, server: afterResetServer })).toEqual({
      kind: 'already-saved',
    });

    const stored: StoredSurfaceDraft = {
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'stage_what_if_1',
      baseRevision: 2,
      baseState: serverAfterRunState,
      patch: settingsPatch,
      dirty: true,
      updatedAt: '2026-12-28T00:00:00.000Z',
      authoredContentSha256: 'sha_lab',
    };
    const reconciled = reconcileDrafts({
      surfaces: [makeLabSurface(serverAfterResetState, 3)],
      overlay: {},
      bases: {},
      readStored: () => stored,
      failedSurfaceIds: new Set(),
    });
    expect(reconciled.overlay).toEqual({});
    expect(reconciled.discarded).toEqual(['stage_what_if_1']);
    expect(reconciled.conflicts).toEqual({});
  });

  it('still restores a labDraft on reload when the request itself was lost (same actionCount)', () => {
    const guessPatch = { labDraft: { guess: 'all' } };
    const stored: StoredSurfaceDraft = {
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'stage_what_if_1',
      baseRevision: 1,
      baseState,
      patch: guessPatch,
      dirty: true,
      updatedAt: '2026-12-28T00:00:00.000Z',
      authoredContentSha256: 'sha_lab',
    };
    const reconciled = reconcileDrafts({
      surfaces: [makeLabSurface(baseState, 1)],
      overlay: {},
      bases: {},
      readStored: () => stored,
      failedSurfaceIds: new Set(),
    });
    expect(reconciled.overlay).toEqual({ stage_what_if_1: guessPatch });
    expect(reconciled.discarded).toEqual([]);
  });

  it('still detects real draft conflicts between two tabs editing at the same actionCount', () => {
    const base: DraftBase = { revision: 1, state: baseState, authoredContentSha256: 'sha_lab' };
    const serverSameAction: DraftBase = {
      revision: 2,
      state: {
        ...baseState,
        labDraft: { settings: { limit: '12', at_limit: 'return' }, guess: null },
      },
      authoredContentSha256: 'sha_lab',
    };
    const outcome = resolveSaveConflict({
      base,
      patch: { labDraft: { settings: { limit: '8' } } },
      server: serverSameAction,
    });
    expect(outcome.kind).toBe('conflict');
  });
});
