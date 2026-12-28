import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  applyLearnerDraftMerge,
  compileLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler, RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import { LabActionError, type LabForm } from '@/lib/labs/shared/form';

/** A tiny form, so these tests don't depend on how the real forms work. */
const counterForm = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/labs/registry', () => ({ getLabForm: () => counterForm.current }));

type Screen = { goal: string; sum: number };
type Draft = { add: number | null };
const form: LabForm<{ form: string; goal: string; secret: string }, Screen, Draft, { type: 'send' }> = {
  form: 'counter',
  actionSchema: z.object({ type: z.literal('send') }).strict() as z.ZodType<{ type: 'send' }>,
  open: (lab) => ({ screen: { goal: lab.goal, sum: 0 }, draft: { add: null } }),
  cleanDraft: (_screen, raw) => {
    const add = (raw as { add?: unknown }).add;
    return { add: typeof add === 'number' ? add : null };
  },
  act({ screen, draft }) {
    if (draft.add === null) throw new LabActionError('Choose a number first.');
    const sum = screen.sum + draft.add;
    return { screen: { ...screen, sum }, draft: { add: null }, completed: sum >= 3 };
  },
  tutorSummary: ({ screen, draft }) => ({ sum: screen.sum, waiting: draft.add }),
  dryRun: () => ({ played: [], problems: [] }),
};
counterForm.current = form;

const LAB = { form: 'counter', goal: 'Reach three.', secret: 'the table of results' };

function openSurface(): ProductionSurfaceRowInternal {
  const compiled = compileLabSurface({
    kind: 'request_lab',
    assetId: 'asset_lab_test',
    title: 'Counting',
    lab: LAB as never,
  });
  return {
    surfaceId: compiled.surfaceId,
    widgetKind: 'request_lab',
    publicSnapshot: compiled.createSurfaceMessage,
    state: compiled.state,
    serverSecrets: compiled.serverSecrets,
  } as unknown as ProductionSurfaceRowInternal;
}

function act(
  surface: ProductionSurfaceRowInternal,
  action: { type: string },
  labDraft: unknown,
  actionCount: number,
  submissionId = `sub_${actionCount}`
): ProductionSurfaceRowInternal {
  const out = executeDeterministicRpcHandler({
    fn: 'runRequestLab',
    surface,
    submissionId,
    args: { action, labDraft, actionCount },
  });
  return { ...surface, publicSnapshot: out.nextCreateSurfaceMessage, state: out.nextState! };
}

describe('Lab engine behind the surface code (#138)', () => {
  it('keeps the table of results on the server', () => {
    const surface = openSurface();
    expect(JSON.stringify(surface.publicSnapshot)).not.toContain(LAB.secret);
    expect(surface.serverSecrets).toEqual({ lab: LAB });
    expect(surface.state).toMatchObject({
      lab: { form: 'counter', actionCount: 0, lastSubmissionId: null, screen: { sum: 0 } },
      labDraft: { add: null },
      completed: false,
    });
  });

  it('runs an action with the unsaved draft, counts it and remembers its id', () => {
    const next = act(openSurface(), { type: 'send' }, { add: 2 }, 0, 'sub_first');
    expect(next.state).toMatchObject({
      lab: { actionCount: 1, lastSubmissionId: 'sub_first', screen: { sum: 2 } },
      labDraft: { add: null },
      completed: false,
    });
    expect(act(next, { type: 'send' }, { add: 1 }, 1).state).toMatchObject({ completed: true });
  });

  it('"Reset" opens the lab again and still counts as an action', () => {
    const next = act(openSurface(), { type: 'send' }, { add: 5 }, 0);
    expect(act(next, { type: 'reset' }, {}, 1).state).toMatchObject({
      lab: { actionCount: 2, screen: { sum: 0 } },
      completed: false,
    });
  });

  it('refuses an action of a tab that is behind, an unknown action and one the form refuses', () => {
    const next = act(openSurface(), { type: 'send' }, { add: 1 }, 0);
    const status = (run: () => unknown) => {
      try {
        run();
      } catch (err) {
        expect(err).toBeInstanceOf(RpcValidationError);
        return (err as RpcValidationError).statusCode;
      }
      return null;
    };
    expect(status(() => act(next, { type: 'send' }, { add: 1 }, 0))).toBe(409);
    expect(status(() => act(next, { type: 'jump' }, { add: 1 }, 1))).toBe(400);
    expect(status(() => act(next, { type: 'send' }, {}, 1))).toBe(400);
  });

  it('saves only the draft from the browser and drops what the screen does not have', () => {
    const surface = openSurface();
    const merged = applyLearnerDraftMerge(surface.publicSnapshot, {
      labDraft: { add: 4, other: 'x' },
    });
    expect(extractSurfaceState(merged)).toMatchObject({ labDraft: { add: 4 }, lab: { actionCount: 0 } });
    expect(extractSurfaceState(merged).labDraft).toEqual({ add: 4 });
    expect(() =>
      applyLearnerDraftMerge(surface.publicSnapshot, { lab: { screen: { sum: 99 } } })
    ).toThrow();
  });

  it('tells the Tutor what is on screen, and nothing for a state it cannot read', () => {
    const surface = openSurface();
    expect(summarizeLabForTutor('request_lab', { ...surface.state, labDraft: { add: 7 } })).toEqual({
      sum: 0,
      waiting: 7,
      completed: false,
    });
    expect(summarizeLabForTutor('request_lab', { title: 'broken' })).toEqual({});
  });
});
