import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';
import {
  buildCheckpointMessage,
  buildDebriefTutorBody,
  buildSurfacePatchBody,
  buildSurfaceRpcBody,
  planDraftRestore,
  shouldClearDraftAfterRpc,
  wasMessageSaved,
} from '@/components/debrief/debrief-client';
import type { PersistedSurfaceDTO, WidgetActionEvent } from '@/lib/contracts';
import type { StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';

/** Limit `POST /api/tutor` puts on each `surfaceProjections[].summary`. */
const ROUTE_MAX_SUMMARY_BYTES = 8_192;

function surface(
  surfaceId: string,
  state: Record<string, unknown>,
  overrides: Partial<PersistedSurfaceDTO> = {}
): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'inline',
    widgetKind: 'config_inspector',
    catalogId: 'catalog',
    title: surfaceId,
    revision: 3,
    state,
    createSurfaceMessage: {},
    ...overrides,
  };
}

function storedDraft(overrides: Partial<StoredSurfaceDraft> = {}): StoredSurfaceDraft {
  return {
    learnerId: 'l1',
    sessionId: 's1',
    surfaceId: 'cfg',
    baseRevision: 2,
    baseState: { notes: '' },
    patch: { notes: 'mine' },
    dirty: true,
    updatedAt: '2026-12-25T00:00:00.000Z',
    authoredContentSha256: 'sha_old',
    ...overrides,
  };
}

const userMessage = (id: string, text: string): UIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
});

const turn = {
  sessionId: 's1',
  logicalTurnId: 'lt_1',
  retry: false,
  userMessage: userMessage('usr_1', 'Why did I miss question 58?'),
  focusItemPosition: 57,
  focusSubmissionId: 'focus_1',
};

describe('Tutor request body', () => {
  it('stays under the route limit in a 60-question Mock Exam Debrief and keeps the unsaved edit', () => {
    const summary = surface(
      'debrief_summary',
      {
        itemChips: Array.from({ length: 60 }, (_, i) => ({
          itemPosition: i,
          questionNumber: i + 1,
          itemId: `mock-exam-1-q${i + 1}`,
          stemPreview: `Question ${i + 1} asks which hook should block an oversized refund before it runs`,
          primaryTaskStatementId: '1.1',
          scenarioId: `scenario_${(i % 4) + 1}`,
        })),
      },
      { placement: 'stage', widgetKind: 'debrief_summary' }
    );
    // Guards the fixture: sending the whole summary is what the route rejected.
    expect(Buffer.byteLength(JSON.stringify(summary.state))).toBeGreaterThan(
      ROUTE_MAX_SUMMARY_BYTES
    );

    const body = buildDebriefTutorBody({
      ...turn,
      surfaces: [summary, surface('cfg', { notes: '' })],
      dirtyDraftOverlay: { cfg: { notes: 'mine' } },
    });

    expect(body.surfaceProjections?.map((p) => [p.surfaceId, p.summary])).toEqual([
      ['cfg', { notes: 'mine' }],
    ]);
    for (const projection of body.surfaceProjections ?? []) {
      expect(Buffer.byteLength(JSON.stringify(projection.summary))).toBeLessThanOrEqual(
        ROUTE_MAX_SUMMARY_BYTES
      );
    }
    expect(body.widgetEvent?.context).toEqual({ focusItemPosition: 57 });
  });

  it('keeps a discussed submission id out of the top level, so a second click is accepted', () => {
    const event: WidgetActionEvent = {
      name: 'discuss_concept_check',
      surfaceId: 'drill_1',
      sourceComponentId: 'root',
      submissionId: 'cc_drill_abc',
      context: { prompt: "Let's discuss my answer." },
    };
    const { text, extra } = buildCheckpointMessage(event);
    const body = buildDebriefTutorBody({
      ...turn,
      ...extra,
      surfaces: [],
      dirtyDraftOverlay: {},
    });
    expect(text).toBe("Let's discuss my answer.");
    expect(body).not.toHaveProperty('submissionId');
    expect(body.widgetEvent).toEqual(event);
  });
});

describe('changed-content guard', () => {
  it('sends the content hash on saves, and the hash and Content Release on widget actions', () => {
    expect(
      buildSurfacePatchBody({
        sessionId: 's1',
        expectedRevision: 3,
        base: { revision: 3, state: {}, authoredContentSha256: 'sha_1' },
        patch: { notes: 'mine' },
      })
    ).toMatchObject({ expectedRevision: 3, expectedAuthoredContentSha256: 'sha_1' });

    const request = {
      surfaceId: 'cfg',
      submissionId: 'cfg_val_1',
      fn: 'validateConfig' as const,
      args: {},
    };
    expect(
      buildSurfaceRpcBody({
        sessionId: 's1',
        contentReleaseId: 'rel_1',
        surface: surface('cfg', {}, { authoredContentSha256: 'sha_1' }),
        request,
      })
    ).toEqual({
      sessionId: 's1',
      ...request,
      expectedAuthoredContentSha256: 'sha_1',
      expectedContentReleaseId: 'rel_1',
    });
  });

  it('leaves the hash out when it is unknown, because Tutor-made activities have none', () => {
    const body = buildSurfacePatchBody({
      sessionId: 's1',
      expectedRevision: 1,
      base: { revision: 1, state: {} },
      patch: {},
    });
    expect(body).not.toHaveProperty('expectedAuthoredContentSha256');
  });
});

describe('planDraftRestore', () => {
  const plan = (
    server: PersistedSurfaceDTO,
    stored: StoredSurfaceDraft | null,
    memory: Pick<Parameters<typeof planDraftRestore>[0], 'overlay' | 'bases'> = {
      overlay: {},
      bases: {},
    }
  ) => planDraftRestore({ surfaces: [server], ...memory, readStored: () => stored });

  it('restores a draft on unchanged content with the base it was written against', () => {
    const result = plan(
      surface('cfg', { notes: '' }, { authoredContentSha256: 'sha_old' }),
      storedDraft()
    );
    expect(result.overlay).toEqual({ cfg: { notes: 'mine' } });
    expect(result.bases.cfg).toEqual({
      revision: 2,
      state: { notes: '' },
      authoredContentSha256: 'sha_old',
    });
    expect(result.drop).toEqual([]);
  });

  it('drops stored and in-memory drafts written for replaced content', () => {
    const server = surface('cfg', { notes: '' }, { authoredContentSha256: 'sha_new' });
    const fromMemory = {
      overlay: { cfg: { notes: 'mine' } },
      bases: { cfg: { revision: 2, state: {}, authoredContentSha256: 'sha_old' } },
    };
    for (const result of [plan(server, storedDraft()), plan(server, null, fromMemory)]) {
      expect(result.overlay).toEqual({});
      expect(result.drop).toEqual(['cfg']);
      expect(result.bases.cfg).toMatchObject({ revision: 3, authoredContentSha256: 'sha_new' });
    }
  });

  it('keeps a draft saved before hashes existed', () => {
    const server = surface('cfg', { notes: '' }, { authoredContentSha256: 'sha_new' });
    const result = plan(server, storedDraft({ authoredContentSha256: undefined }));
    expect(result.overlay).toEqual({ cfg: { notes: 'mine' } });
  });

  it('prefers the newer in-memory edit over its stored copy', () => {
    const result = plan(surface('cfg', { notes: '' }), storedDraft(), {
      overlay: { cfg: { notes: 'mine, continued' } },
      bases: { cfg: { revision: 2, state: { notes: '' } } },
    });
    expect(result.overlay).toEqual({ cfg: { notes: 'mine, continued' } });
  });
});

describe('shouldClearDraftAfterRpc', () => {
  const patch = { draftFiles: { main: 'edited' } };

  it('keeps files the server did not save when a configuration is checked', () => {
    expect(
      shouldClearDraftAfterRpc({
        usesUpDraft: false,
        draftChangedSinceStart: false,
        patch,
        serverState: { draftFiles: { main: 'original' }, lastValidation: {} },
      })
    ).toBe(false);
  });

  it('clears a draft the action used up or the server already has', () => {
    const base = { draftChangedSinceStart: false, patch };
    expect(shouldClearDraftAfterRpc({ ...base, usesUpDraft: true, serverState: {} })).toBe(true);
    expect(shouldClearDraftAfterRpc({ ...base, usesUpDraft: false, serverState: patch })).toBe(
      true
    );
  });

  it('never clears an edit made while the action was running', () => {
    expect(
      shouldClearDraftAfterRpc({
        usesUpDraft: true,
        draftChangedSinceStart: true,
        patch,
        serverState: patch,
      })
    ).toBe(false);
  });
});

describe('wasMessageSaved', () => {
  it('finds the new message and is not fooled by an older identical one', () => {
    const older = userMessage('msg_1', 'Try again');
    const before = new Set(['msg_1']);
    expect(wasMessageSaved([older], before, 'Try again')).toBe(false);
    expect(wasMessageSaved([older, userMessage('msg_3', 'Try again')], before, ' Try again ')).toBe(
      true
    );
  });
});
