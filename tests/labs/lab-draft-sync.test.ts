import { describe, expect, it } from 'vitest';
import {
  decideDraftPatchConflict,
  reconcileDrafts,
  resolveSaveConflict,
  type DraftBase,
} from '@/components/lesson/lesson-workspace-logic';
import { decideStoredDraft, type StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';
import type { UnconfirmedDraftSend } from '@/lib/a2ui/step-resilience';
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

describe('In-flight draft PATCH 409 race across committed lab Run/Reset (#163, ADR-0008)', () => {
  const rev1Base: DraftBase = {
    revision: 1,
    authoredContentSha256: 'sha_lab',
    state: {
      lab: { form: 'guess_and_run', actionCount: 0, lastSubmissionId: null, screen: {} },
      labDraft: { settings: { tool_return: 'empty_list' }, guess: null },
      completed: false,
    },
  };

  const rev2AfterRun: DraftBase = {
    revision: 2,
    authoredContentSha256: 'sha_lab',
    state: {
      lab: { form: 'guess_and_run', actionCount: 1, lastSubmissionId: 'lab_run_1', screen: {} },
      labDraft: { settings: { tool_return: 'empty_list' }, guess: null },
      completed: false,
    },
  };

  const rev3AfterSecondRun: DraftBase = {
    revision: 3,
    authoredContentSha256: 'sha_lab',
    state: {
      lab: { form: 'guess_and_run', actionCount: 2, lastSubmissionId: 'lab_run_2', screen: {} },
      labDraft: { settings: { tool_return: 'protocol_error' }, guess: null },
      completed: false,
    },
  };

  const protocolErrorPatch = {
    labDraft: { settings: { tool_return: 'protocol_error' } },
  };

  it('resends a new draft on baseNow instead of dropping it when a stale PATCH 409 returns server.revision === baseNow.revision', () => {
    // Exact #163 bug: debounced PATCH started at rev 1 (actionCount 0), Run #1 committed rev 2
    // (actionCount 1) updating baseNow, learner picked protocol_error on rev 2, then stale PATCH
    // returns 409 with server.revision === 2.
    const plan = decideDraftPatchConflict({
      baseAtStart: rev1Base,
      baseNow: rev2AfterRun,
      server: rev2AfterRun,
      latestPatch: protocolErrorPatch,
      resolvingConflict: false,
    });
    expect(plan).toEqual({ kind: 'resend-on-current-base' });
  });

  it('ignores a stale 409 at or behind baseNow when no new draft exists', () => {
    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev2AfterRun,
        latestPatch: undefined,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'ignore-stale' });

    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: undefined,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'ignore-stale' });

    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'resend-on-current-base' });
  });

  it('uses baseNow (not stale baseAtStart) when server moved strictly ahead of baseNow', () => {
    // Another tab saved a disjoint draft field (guess) on top of rev 2 (still actionCount 1).
    const rev3DisjointGuess: DraftBase = {
      revision: 3,
      authoredContentSha256: 'sha_lab',
      state: {
        ...rev2AfterRun.state,
        labDraft: { settings: { tool_return: 'empty_list' }, guess: 'guess_cant_say' },
      },
    };
    const staleUnconfirmedFromRev1: UnconfirmedDraftSend[] = [
      {
        baseRevision: 1,
        patch: { labDraft: { guess: 'guess_lookup_failed' } },
        expectedState: {
          ...rev1Base.state,
          labDraft: { settings: { tool_return: 'empty_list' }, guess: 'guess_lookup_failed' },
        },
      },
    ];

    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev3DisjointGuess,
        latestPatch: protocolErrorPatch,
        resolvingConflict: false,
        unconfirmedSends: staleUnconfirmedFromRev1,
      })
    ).toEqual({ kind: 'resend', patch: protocolErrorPatch });

    // Another tab edited the SAME setting at actionCount 1 -> real conflict, never silent wipe.
    const rev3ConflictingSetting: DraftBase = {
      revision: 3,
      authoredContentSha256: 'sha_lab',
      state: {
        ...rev2AfterRun.state,
        labDraft: { settings: { tool_return: 'text_no_flag' }, guess: null },
      },
    };
    const conflictPlan = decideDraftPatchConflict({
      baseAtStart: rev1Base,
      baseNow: rev2AfterRun,
      server: rev3ConflictingSetting,
      latestPatch: protocolErrorPatch,
      resolvingConflict: false,
    });
    expect(conflictPlan.kind).toBe('conflict');

    // Another tab ran a newer action (actionCount 2 > baseNow's 1) -> drop settled draft.
    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev3AfterSecondRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'already-saved' });

    // No local edit on baseNow and server is strictly ahead -> adopt server.
    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev3AfterSecondRun,
        latestPatch: undefined,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'adopt-server' });
  });

  it('preserves existing conflict resolution when resolvingConflict is true or base did not advance', () => {
    // When base did not advance locally and server jumped to actionCount 1, old rev-1 guess is settled.
    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev1Base,
        server: rev2AfterRun,
        latestPatch: { labDraft: { guess: 'guess_lookup_failed' } },
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'already-saved' });

    // When explicitly resolving a conflict, do not short-circuit on baseNow > baseAtStart.
    expect(
      decideDraftPatchConflict({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev2AfterRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: true,
      })
    ).toEqual({ kind: 'already-saved' });
  });
});
