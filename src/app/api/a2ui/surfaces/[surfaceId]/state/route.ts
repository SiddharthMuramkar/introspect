import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import type {
  PersistedSurfaceDTO,
  SurfaceStatePatchResponse,
} from '@/lib/contracts';
import { applyLearnerDraftMerge } from '@/lib/a2ui/server-compiler';
import {
  getSessionForUser,
  getSurfaceRow,
  updateSurfaceWithRevision,
  type SurfaceRowInternal,
} from '@/lib/db/store';

export const dynamic = 'force-dynamic';

const PatchStateSchema = z.object({
  sessionId: z.string().min(1).max(120),
  expectedRevision: z.number().int().min(1),
  draftPatch: z.record(z.string(), z.unknown()),
});

function toPublicSurfaceDto(row: SurfaceRowInternal): PersistedSurfaceDTO {
  return {
    surfaceId: row.surfaceId,
    placement: row.placement,
    widgetKind: row.widgetKind,
    catalogId: row.catalogId,
    title: row.title,
    revision: row.revision,
    createSurfaceMessage: row.createSurfaceMessage,
  };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ surfaceId: string }> }
) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { surfaceId } = await context.params;
  if (!surfaceId || surfaceId.length > 80) {
    return NextResponse.json({ error: 'Invalid surfaceId' }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PatchStateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid state patch payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { sessionId, expectedRevision, draftPatch } = parsed.data;

  const session = await getSessionForUser(sessionId, learner.learnerId);
  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const surfaceRow = await getSurfaceRow(sessionId, surfaceId);
  if (!surfaceRow) {
    return NextResponse.json({ error: `Surface "${surfaceId}" not found` }, { status: 404 });
  }

  // Fast-path conflict check before computing merge
  if (surfaceRow.revision !== expectedRevision) {
    const conflictBody: SurfaceStatePatchResponse = {
      ok: false,
      conflict: true,
      revision: surfaceRow.revision,
      surface: toPublicSurfaceDto(surfaceRow),
    };
    return NextResponse.json(conflictBody, { status: 409 });
  }

  let nextCreateSurfaceMessage: Record<string, unknown>;
  try {
    nextCreateSurfaceMessage = applyLearnerDraftMerge(
      surfaceRow.createSurfaceMessage,
      draftPatch
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid learner draft patch' },
      { status: 400 }
    );
  }

  const updated = await updateSurfaceWithRevision(
    sessionId,
    surfaceId,
    expectedRevision,
    JSON.stringify(nextCreateSurfaceMessage)
  );

  if (!updated.updated) {
    const current = updated.currentRow ?? toPublicSurfaceDto(surfaceRow);
    const conflictBody: SurfaceStatePatchResponse = {
      ok: false,
      conflict: true,
      revision: current.revision,
      surface: current,
    };
    return NextResponse.json(conflictBody, { status: 409 });
  }

  const okBody: SurfaceStatePatchResponse = {
    ok: true,
    revision: updated.revision,
    surface: updated.surface,
  };
  return NextResponse.json(okBody, { status: 200 });
}
