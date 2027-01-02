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

// Reviewed #244 asset revisions. An intentional rollback can return to the exact prior asset.
const NEUTRAL_SHARED_ASSET_REVISIONS: Readonly<
  Record<string, { previous: string; neutral: string }>
> = {
  asset_d1_t2_l2_isolation_check: {
    previous: "b4060ad9d8881067033a8ed552d107bdf8577a925b65deeafebf9338c1e3c009",
    neutral: "9af3a46176d7d435bd91f18f51c75c7d6e6bd3f2eec7605d513d2d1f9c4a1ab4",
  },
  asset_d1_t2_l2_quiz_2: {
    previous: "b935ea70454ed6dd1b15f412345e8c13714fa50bcfa0d400be6a199fa96933fb",
    neutral: "33fcd4fed739dedaead5bbb6d1817af48b5b2adc92bec315aa5d26ef53af3777",
  },
  asset_d1_t2_l2_quiz_2_twin: {
    previous: "73984dfca964b5a5ec154fbd495bb897c55c06b06d561b90f34b4db9273c0d13",
    neutral: "32795e1df1fa0c28880aa10a07e2beb5862829c1650674e8a64863e6db597542",
  },
  asset_d2_t3_l1_server_choice_check: {
    previous: "8d08e1c8ed25eec2aea7f1879c5351efdc0d298c1d9494dbdefd881e21e26867",
    neutral: "2f4b68bbfb15c98a6c3b17337575277e3e87d84a6fc578f366a7e8c72c08e3ad",
  },
  asset_d3_t2_l1_team_menu_lab: {
    previous: "6fb39c57c6c46efc8c0b5f5fe9d4956377e02390e611841d305fe098c1822023",
    neutral: "566b69baa92e09355e92dc8f747b9a89d733c2d9bac287725c6553fd843008cc",
  },
  asset_d4_t1_l2_quiz_1: {
    previous: "03e0675e20d0b6f4d9586910db841cfd09bd89e45c66aa39246bb312d759ed71",
    neutral: "5262f9932321e3a734eded89212955a5f0966636acec9dc908682aec11652c56",
  },
  asset_d4_t1_l2_quiz_1_twin: {
    previous: "f712fbad83375a11901c1488923f946093a74a35168e99521811623daa356b8d",
    neutral: "5733ba7764c955326dc358c51aacd596f8b4caaaffdf60f7822eab8ea227e5ed",
  },
  asset_d4_t2_l1_json_request: {
    previous: "8834b0b99bd22810b5bd2ac47fa57541bae3f9e6e4068bc81144263d37c5cc37",
    neutral: "21a8a5172ce5241c0e48d0af465b43288b2b560a5662200089c2d8b3a9897a7a",
  },
  asset_d4_t2_l1_quote_checks_lab: {
    previous: "f66be84fea1d6ef9493830f8edd44da75e48e47d861c0efe1677c34243716e3e",
    neutral: "f33c676810f28da88a3e857db4b493b64ef038c8b6acd2ee41adc146f7d4fe9a",
  },
  asset_d4_t2_l1_schema_inspector: {
    previous: "647990098fe717e7998655697c4e771bc47f30b105940be5c958089d2bdc85b7",
    neutral: "2ac962ece13a5dfad3c27d41b7f8c7b41f2af9d01ee1592c4e3aa077ee511c22",
  },
  asset_d4_t3_l1_job_board_lab: {
    previous: "24c4c94930acd70ea25d6e9edb152db6419bac93b6bf1248b73e69b98c0ea93d",
    neutral: "093689856f3659045217a9c3519b1f9bf0cd948e087fbd5c3764d81e532fada0",
  },
  asset_d5_t1_l2_quiz_1_twin: {
    previous: "45e883320336ecc273318ec9083e073c41020a045f15285ef2d90b95e79b4024",
    neutral: "25476fde6a41b603e8c63f0dc22bc8f7caa848ecf5a36690ee6480b6a6635507",
  },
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
  const reviewed = NEUTRAL_SHARED_ASSET_REVISIONS[next.asset_id];
  if (
    !reviewed ||
    !previous ||
    (surface.authoredContentSha256 != null &&
      surface.authoredContentSha256 !== previous.content_sha256) ||
    surface.widgetKind !== next.widget_kind
  ) {
    return false;
  }
  const movesToNeutral = next.content_sha256 === reviewed.neutral;
  const returnsToPrevious =
    previous.content_sha256 === reviewed.neutral && next.content_sha256 === reviewed.previous;
  if (!movesToNeutral && !returnsToPrevious) return false;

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
