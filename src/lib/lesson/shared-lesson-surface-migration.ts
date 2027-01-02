import { isDeepStrictEqual } from 'node:util';
import { DETERMINISTIC_RPC_REGISTRY } from '@/lib/a2ui/rpc-handlers';
import {
  applyLearnerDraftMerge,
  extractSurfaceState,
  replaceSurfaceState,
} from '@/lib/a2ui/server-compiler';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { SizeScreen } from '@/lib/labs/request-lab/size/types';
import { isRecord, type LabState } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunScreen } from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { RawLessonAssetRow } from './step-widgets';

// The reviewed #244 revisions opt in to migration. Later edits still use the default reset.
const NEUTRAL_SHARED_ASSET_HASHES: Readonly<Record<string, string>> = {
  asset_d1_t2_l2_isolation_check: '9af3a46176d7d435bd91f18f51c75c7d6e6bd3f2eec7605d513d2d1f9c4a1ab4',
  asset_d1_t2_l2_quiz_2: '566a4d7279dbad798c9236cb5e9feda94130cdf4bebf0301fafc5120ef4235f2',
  asset_d1_t2_l2_quiz_2_twin: '32795e1df1fa0c28880aa10a07e2beb5862829c1650674e8a64863e6db597542',
  asset_d2_t3_l1_server_choice_check: '2f4b68bbfb15c98a6c3b17337575277e3e87d84a6fc578f366a7e8c72c08e3ad',
  asset_d3_t2_l1_team_menu_lab: '566b69baa92e09355e92dc8f747b9a89d733c2d9bac287725c6553fd843008cc',
  asset_d4_t1_l2_quiz_1: '830632d17fed4bb74f00f8a1dc8faf9594288dfaca90c5d70b51da478fa1a7a1',
  asset_d4_t1_l2_quiz_1_twin: '5733ba7764c955326dc358c51aacd596f8b4caaaffdf60f7822eab8ea227e5ed',
  asset_d4_t2_l1_json_request: '21a8a5172ce5241c0e48d0af465b43288b2b560a5662200089c2d8b3a9897a7a',
  asset_d4_t2_l1_quote_checks_lab: 'f33c676810f28da88a3e857db4b493b64ef038c8b6acd2ee41adc146f7d4fe9a',
  asset_d4_t2_l1_schema_inspector: '2ac962ece13a5dfad3c27d41b7f8c7b41f2af9d01ee1592c4e3aa077ee511c22',
  asset_d4_t3_l1_job_board_lab: '093689856f3659045217a9c3519b1f9bf0cd948e087fbd5c3764d81e532fada0',
  asset_d5_t1_l2_quiz_1_twin: '25476fde6a41b603e8c63f0dc22bc8f7caa848ecf5a36690ee6480b6a6635507',
};

const OBSOLETE_ITEM_TYPE_PATHS = new Set([
  'input_schema.properties.covered_regions.items.oneOf',
  'parameters.properties.covered_regions.items.oneOf',
  'inputSchema.properties.covered_regions.items.oneOf',
]);

function stateContract(asset: WidgetAssetDocument): unknown {
  switch (asset.widget_kind) {
    case 'concept_check': {
      const { tutor_notes, prompt_markdown, options, server_only, ...contract } = asset;
      const { explanation_summary, per_option_rationales, ...grading } = server_only;
      return {
        ...contract,
        options: options.map(({ label, ...option }) => option),
        server_only: grading,
      };
    }
    case 'config_inspector':
      return {
        ...asset,
        validation_rules: asset.validation_rules?.map((rule) =>
          rule.type === 'value_present' && rule.id === 'contract_array_items_defined'
            ? {
                ...rule,
                any_of_paths: rule.any_of_paths?.filter(
                  (path) => !OBSOLETE_ITEM_TYPE_PATHS.has(path)
                ),
              }
            : rule
        ),
      };
    case 'request_lab': {
      const { tutor_notes, lab, ...contract } = asset;
      if (lab.form !== 'size') return asset;
      return { ...contract, lab: { ...lab, results: lab.results.map(({ why, ...row }) => row) } };
    }
    case 'what_if_lab': {
      const { tutor_notes, lab, ...contract } = asset;
      if (lab.form !== 'guess_and_run') return asset;
      return {
        ...contract,
        lab: {
          ...lab,
          rows: lab.rows.map((row) => ({
            ...row,
            outcomes: row.outcomes.map(({ text, ...outcome }) => outcome),
          })),
          results: lab.results.map(({ why, note, ...row }) => row),
        },
      };
    }
    default:
      return asset;
  }
}

export function canRetainSharedLessonSurfaceState(
  surface: ProductionSurfaceRowInternal,
  previous: RawLessonAssetRow | undefined,
  next: RawLessonAssetRow
): boolean {
  const reviewedHash = NEUTRAL_SHARED_ASSET_HASHES[next.asset_id];
  if (
    !reviewedHash ||
    !previous ||
    next.content_sha256 !== reviewedHash ||
    (surface.authoredContentSha256 != null &&
      surface.authoredContentSha256 !== previous.content_sha256) ||
    surface.widgetKind !== next.widget_kind
  ) {
    return false;
  }
  const oldAsset = WidgetAssetSchema.safeParse(previous.asset_json);
  const newAsset = WidgetAssetSchema.safeParse(next.asset_json);
  return (
    oldAsset.success &&
    newAsset.success &&
    isDeepStrictEqual(stateContract(oldAsset.data), stateContract(newAsset.data))
  );
}

/** Rebuild settled feedback from current definitions without recording an action or changing progress. */
export function restoreSharedLessonSurfaceState(
  previous: ProductionSurfaceRowInternal,
  fresh: ProductionSurfaceRowInternal,
  asset: WidgetAssetDocument,
  now: Date
): Record<string, unknown> {
  const saved = previous.state;
  let snapshot = fresh.publicSnapshot;
  const run = (
    fn: 'checkConceptAnswer' | 'validateConfig' | 'runRequestLab',
    submissionId: string,
    args: Record<string, unknown>,
    nowIso: string
  ) =>
    DETERMINISTIC_RPC_REGISTRY[fn]({
      surface: { ...fresh, publicSnapshot: snapshot },
      submissionId,
      args,
      nowIso,
    }).nextCreateSurfaceMessage;

  if (asset.widget_kind === 'concept_check') {
    for (const attempt of [saved.firstAttempt, saved.grading ?? saved.result ?? saved.lastResult]) {
      if (!isRecord(attempt) || typeof attempt.submissionId !== 'string') continue;
      snapshot = run(
        'checkConceptAnswer',
        attempt.submissionId,
        {
          selectedOptionId: attempt.selectedOptionId,
          selectedOptionIds: attempt.selectedOptionIds,
          revealAnswer: attempt.revealedAnswer === true,
        },
        typeof attempt.scoredAt === 'string' ? attempt.scoredAt : now.toISOString()
      );
    }
    return applyLearnerDraftMerge(snapshot, {
      selectedOptionId: saved.selectedOptionId,
      selectedOptionIds: saved.selectedOptionIds,
    });
  }

  if (asset.widget_kind === 'config_inspector') {
    snapshot = applyLearnerDraftMerge(snapshot, {
      draftFiles: saved.draftFiles,
      activeTab: saved.activeTab,
      notes: saved.notes,
    });
    const lastValidation = saved.lastValidation;
    if (
      isRecord(lastValidation) &&
      typeof lastValidation.submissionId === 'string' &&
      !saved.validationStale &&
      isDeepStrictEqual(lastValidation.checkedFiles, extractSurfaceState(snapshot).draftFiles)
    ) {
      snapshot = run(
        'validateConfig',
        lastValidation.submissionId,
        { beatId: lastValidation.beatId },
        now.toISOString()
      );
    }
    return snapshot;
  }

  const freshState = extractSurfaceState(snapshot);
  const oldLab = saved.lab as LabState<GuessAndRunScreen | SizeScreen> | undefined;
  if (
    oldLab?.form === 'guess_and_run' &&
    asset.widget_kind === 'what_if_lab' &&
    asset.lab.form === 'guess_and_run' &&
    'run' in oldLab.screen &&
    oldLab.screen.run
  ) {
    const priorRun = oldLab.screen.run;
    const rebuiltRun = evaluateRun(asset.lab, {
      settings: priorRun.settings,
      guess: null,
      previous: null,
    });
    if (!rebuiltRun) throw new Error('The saved lab run no longer matches its controls');
    for (const [id, row] of Object.entries(rebuiltRun.rows)) {
      row.changed = priorRun.rows[id]?.changed ?? false;
    }
    const freshLab = freshState.lab as LabState<GuessAndRunScreen>;
    snapshot = replaceSurfaceState(snapshot, {
      ...freshState,
      lab: {
        ...oldLab,
        screen: {
          ...freshLab.screen,
          run: { ...rebuiltRun, guessed: priorRun.guessed, number: priorRun.number },
        },
      },
      completed: rebuiltRun.goalReached,
    });
  } else if (
    oldLab?.form === 'size' &&
    'sentSettings' in oldLab.screen &&
    oldLab.screen.sentSettings &&
    oldLab.lastSubmissionId
  ) {
    const rebuilt = run(
      'runRequestLab',
      oldLab.lastSubmissionId,
      {
        action: { type: 'send' },
        actionCount: 0,
        labDraft: { settings: oldLab.screen.sentSettings },
      },
      now.toISOString()
    );
    const next = extractSurfaceState(rebuilt);
    snapshot = replaceSurfaceState(rebuilt, {
      ...next,
      lab: { ...oldLab, screen: (next.lab as LabState<SizeScreen>).screen },
    });
  } else if (oldLab) {
    // A reset or an opening draft has no settled outcome to replay.
    const freshLab = freshState.lab as LabState;
    snapshot = replaceSurfaceState(snapshot, {
      ...freshState,
      lab: { ...freshLab, actionCount: oldLab.actionCount, lastSubmissionId: oldLab.lastSubmissionId },
    });
  }
  return applyLearnerDraftMerge(snapshot, { labDraft: saved.labDraft });
}
