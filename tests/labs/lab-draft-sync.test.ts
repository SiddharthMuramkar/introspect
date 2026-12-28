import { describe, expect, it } from 'vitest';
import {
  reconcileDrafts,
  resolveDraftPatch409,
  resolveSaveConflict,
  type DraftBase,
} from '@/components/lesson/lesson-workspace-logic';
import {
  decideStoredDraft,
  isSettledLabDraft,
  type StoredSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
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

  describe('stale 409 race after RPC advances baseNow (#170)', () => {
    const rev3State = {
      lab: { form: 'order', actionCount: 2, lastSubmissionId: 'lab_2', screen: { sends: 2 } },
      labDraft: { order: ['pitches', 'rules', 'prices'], moved: false },
      completed: false,
    };
    const rev4State = {
      lab: { form: 'order', actionCount: 3, lastSubmissionId: 'lab_3', screen: { sends: 1 } },
      labDraft: { order: ['rules', 'pitches', 'prices'], moved: false },
      completed: false,
    };
    const rev5State = {
      lab: { form: 'order', actionCount: 4, lastSubmissionId: 'lab_4', screen: { sends: 2 } },
      labDraft: { order: ['rules', 'pitches', 'prices'], moved: false },
      completed: false,
    };
    const baseAtStart: DraftBase = { revision: 3, state: rev3State, authoredContentSha256: 'sha_order' };
    const baseNow: DraftBase = { revision: 5, state: rev5State, authoredContentSha256: 'sha_order' };
    const postRpcPatch = { labDraft: { order: ['prices', 'pitches', 'rules'], moved: true } };

    it('re-saves post-RPC edits instead of clearing them when stale 409 returns server.revision === baseNow.revision', () => {
      const serverAt5: DraftBase = { revision: 5, state: rev5State, authoredContentSha256: 'sha_order' };
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverAt5,
          latestPatch: postRpcPatch,
        })
      ).toEqual({ kind: 'stale-retry' });
    });

    it('re-saves post-RPC edits when stale 409 returns an even older server.revision < baseNow.revision', () => {
      const serverAt4: DraftBase = { revision: 4, state: rev4State, authoredContentSha256: 'sha_order' };
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverAt4,
          latestPatch: postRpcPatch,
        })
      ).toEqual({ kind: 'stale-retry' });
    });

    it('ignores stale 409 when no local edits remain and server.revision <= baseNow.revision', () => {
      const serverAt5: DraftBase = { revision: 5, state: rev5State, authoredContentSha256: 'sha_order' };
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverAt5,
          latestPatch: undefined,
        })
      ).toEqual({ kind: 'stale-ignore' });
    });

    it('resolves against baseNow (not stale baseAtStart) when another tab moved server.revision > baseNow.revision', () => {
      // Another tab edited labDraft at the same actionCount (4) -> revision 6.
      // Passing stale baseAtStart (actionCount 2) would falsely drop postRpcPatch as already-saved!
      const serverOtherTabDraft: DraftBase = {
        revision: 6,
        state: {
          ...rev5State,
          labDraft: { order: ['rules', 'prices', 'pitches'], moved: true },
        },
        authoredContentSha256: 'sha_order',
      };
      const conflictOutcome = resolveDraftPatch409({
        baseAtStart,
        baseNow,
        server: serverOtherTabDraft,
        latestPatch: postRpcPatch,
      });
      expect(conflictOutcome.kind).toBe('conflict');

      // Another tab ran an RPC (actionCount 5 > baseNow's actionCount 4) -> labDraft is settled.
      const serverOtherTabRpc: DraftBase = {
        revision: 6,
        state: {
          lab: { form: 'order', actionCount: 5, lastSubmissionId: 'lab_5', screen: { sends: 1 } },
          labDraft: { order: ['rules', 'prices', 'pitches'], moved: false },
          completed: false,
        },
        authoredContentSha256: 'sha_order',
      };
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverOtherTabRpc,
          latestPatch: postRpcPatch,
        })
      ).toEqual({ kind: 'already-saved' });

      // No local draft left and server is genuinely ahead of baseNow -> adopt server.
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverOtherTabRpc,
          latestPatch: undefined,
        })
      ).toEqual({ kind: 'adopt-server' });
    });

    it('still flags content-replaced if authoredContentSha256 changed at server.revision === baseNow.revision', () => {
      const serverReplaced: DraftBase = {
        revision: 5,
        state: rev5State,
        authoredContentSha256: 'sha_order_v2',
      };
      expect(
        resolveDraftPatch409({
          baseAtStart,
          baseNow,
          server: serverReplaced,
          latestPatch: postRpcPatch,
        })
      ).toEqual({ kind: 'content-replaced' });
    });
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
    const plan = resolveDraftPatch409({
      baseAtStart: rev1Base,
      baseNow: rev2AfterRun,
      server: rev2AfterRun,
      latestPatch: protocolErrorPatch,
      resolvingConflict: false,
    });
    expect(plan).toEqual({ kind: 'stale-retry' });
  });

  it('ignores a stale 409 at or behind baseNow when no new draft exists', () => {
    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev2AfterRun,
        latestPatch: undefined,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'stale-ignore' });

    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: undefined,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'stale-ignore' });

    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'stale-retry' });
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
      resolveDraftPatch409({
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
    const conflictPlan = resolveDraftPatch409({
      baseAtStart: rev1Base,
      baseNow: rev2AfterRun,
      server: rev3ConflictingSetting,
      latestPatch: protocolErrorPatch,
      resolvingConflict: false,
    });
    expect(conflictPlan.kind).toBe('conflict');

    // Another tab ran a newer action (actionCount 2 > baseNow's 1) -> drop settled draft.
    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev3AfterSecondRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'already-saved' });

    // No local edit on baseNow and server is strictly ahead -> adopt server.
    expect(
      resolveDraftPatch409({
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
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev1Base,
        server: rev2AfterRun,
        latestPatch: { labDraft: { guess: 'guess_lookup_failed' } },
        resolvingConflict: false,
      })
    ).toEqual({ kind: 'already-saved' });

    // When explicitly resolving a conflict at the same revision as baseNow, do not short-circuit.
    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev2AfterRun,
        server: rev2AfterRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: true,
      })
    ).toEqual({ kind: 'already-saved' });

    // Even when resolvingConflict is true, a strictly older 409 (server.revision < baseNow.revision)
    // must NEVER bypass the stale guard, rewind a newer committed RPC, or reopen a stale conflict.
    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: protocolErrorPatch,
        resolvingConflict: true,
      })
    ).toEqual({ kind: 'stale-retry' });

    expect(
      resolveDraftPatch409({
        baseAtStart: rev1Base,
        baseNow: rev3AfterSecondRun,
        server: rev2AfterRun,
        latestPatch: undefined,
        resolvingConflict: true,
      })
    ).toEqual({ kind: 'stale-ignore' });
  });

  it('identifies settled lab drafts whose base actionCount is behind the server actionCount', () => {
    expect(isSettledLabDraft(protocolErrorPatch, rev1Base.state, rev2AfterRun.state)).toBe(true);
    expect(isSettledLabDraft(protocolErrorPatch, rev2AfterRun.state, rev2AfterRun.state)).toBe(
      false
    );
    expect(isSettledLabDraft({ notes: 'hello' }, rev1Base.state, rev2AfterRun.state)).toBe(false);
  });
});
