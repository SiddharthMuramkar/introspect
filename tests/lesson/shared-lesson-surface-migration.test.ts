import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { DETERMINISTIC_RPC_REGISTRY } from '@/lib/a2ui/rpc-handlers';
import { extractSurfaceState } from '@/lib/a2ui/server-compiler';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { computeWidgetAssetSha256 } from '@/lib/content/hash';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabState } from '@/lib/labs/shared/form';
import {
  canRetainSharedLessonSurfaceState,
  restoreSharedLessonSurfaceState,
} from '@/lib/lesson/shared-lesson-surface-migration';
import { compileAuthoredWidgetAsset, type RawLessonAssetRow } from '@/lib/lesson/step-widgets';

const now = new Date('2027-01-02T02:00:00Z');
const oldCopy = 'This feedback belongs to the old release. ';

function assetRow(asset: WidgetAssetDocument): RawLessonAssetRow {
  return {
    asset_id: asset.asset_id,
    widget_kind: asset.widget_kind,
    title: asset.title,
    asset_json: asset,
    content_sha256: computeWidgetAssetSha256(asset),
  };
}

function surfaceFor(asset: WidgetAssetDocument): ProductionSurfaceRowInternal {
  const compiled = compileAuthoredWidgetAsset({
    asset,
    sessionId: 'shared-lesson-compat',
    citationIndices: [],
    fallbackTaskStatement: '4.2',
  });
  return {
    sessionId: 'shared-lesson-compat',
    surfaceId: compiled.surfaceId,
    widgetKind: compiled.widgetKind,
    title: compiled.title,
    placement: compiled.placement,
    state: compiled.state,
    publicSnapshot: compiled.createSurfaceMessage,
    serverSecrets: compiled.serverSecrets,
    revision: 1,
    assetId: asset.asset_id,
    authoredContentSha256: computeWidgetAssetSha256(asset),
    displayOrder: 0,
    isActiveStageTab: true,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

describe('compatible Shared Lesson lab releases', () => {
  it.each([
    'domain-3/asset_d3_t2_l1_team_menu_lab.yaml',
    'domain-4/asset_d4_t2_l1_quote_checks_lab.yaml',
    'domain-4/asset_d4_t2_l1_json_request.yaml',
    'domain-4/asset_d4_t3_l1_job_board_lab.yaml',
  ])('rebuilds %s feedback without another learner action', (path) => {
    const nextAsset = WidgetAssetSchema.parse(parse(readFileSync(`content/assets/${path}`, 'utf8')));
    if (nextAsset.widget_kind !== 'what_if_lab' && nextAsset.widget_kind !== 'request_lab') {
      throw new Error('Expected a lab asset');
    }
    const previousAsset = structuredClone(nextAsset);
    const isWhatIf = previousAsset.lab.form === 'guess_and_run';
    if (previousAsset.lab.form !== 'guess_and_run' && previousAsset.lab.form !== 'size') {
      throw new Error('Expected a supported lab form');
    }
    for (const row of previousAsset.lab.results) row.why = `${oldCopy}${row.why}`;
    const previous = surfaceFor(previousAsset);
    const fn = isWhatIf ? 'runWhatIfLab' : 'runRequestLab';
    const act = DETERMINISTIC_RPC_REGISTRY[fn]({
      surface: previous,
      submissionId: 'previous-lab-run',
      args: {
        action: { type: isWhatIf ? 'run' : 'send' },
        actionCount: 0,
        labDraft: previousAsset.lab.form === 'guess_and_run'
          ? { guess: previousAsset.lab.guess.options[0].id }
          : {},
      },
      nowIso: now.toISOString(),
    });
    const saved = { ...previous, publicSnapshot: act.nextCreateSurfaceMessage, state: act.nextState };
    expect(JSON.stringify(saved.state)).toContain(oldCopy);
    expect(canRetainSharedLessonSurfaceState(saved, assetRow(previousAsset), assetRow(nextAsset))).toBe(true);

    const fresh = surfaceFor(nextAsset);
    const restored = restoreSharedLessonSurfaceState(saved, fresh, nextAsset, now);
    expect(JSON.stringify(restored)).not.toContain(oldCopy);
    const state = extractSurfaceState(restored);
    const lab = state.lab as LabState;
    expect(lab.actionCount).toBe(1);
    expect(lab.lastSubmissionId).toBe('previous-lab-run');
    expect(state.labDraft).toEqual(saved.state.labDraft);
    expect(state.completed).toBe(saved.state.completed);

    const laterAsset = structuredClone(nextAsset);
    laterAsset.title += ' revised';
    expect(canRetainSharedLessonSurfaceState(saved, assetRow(previousAsset), assetRow(laterAsset))).toBe(false);
  });
});
