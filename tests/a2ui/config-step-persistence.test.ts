import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyLearnerDraftMerge,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import {
  listProductionSurfaces,
  toPublicProductionSurfaceDto,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { ConfigInspectorAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { ConfigValidationResult } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

function loadAsset(fullPath: string): ConfigInspectorAsset {
  return ConfigInspectorAssetSchema.parse(parseYaml(fs.readFileSync(fullPath, 'utf8')));
}

describe('Ticket #143 — Server persistence for Step validation, Check again, Reset, and Step switching', () => {
  it('stores exerciseSteps strictly in serverSecrets and executes Step-scoped RPC + Check again + Reset', () => {
    const asset = loadAsset(
      path.resolve(process.cwd(), 'content/assets/domain-1/asset_d1_t3_l2_hooks_config.yaml')
    );
    const compiled = compileAuthoredWidgetAsset({
      asset,
      sessionId: 'sess_143_unit',
      citationIndices: [1],
    });

    // exerciseSteps stays strictly in serverSecrets, never in public surface
    expect(Array.isArray(compiled.serverSecrets?.exerciseSteps)).toBe(true);
    expect(JSON.stringify(compiled.createSurfaceMessage)).not.toContain('exerciseSteps');
    expect(() => assertZeroSecretsSerialized(compiled.createSurfaceMessage, 'unit')).not.toThrow();

    const makeRow = (snapshot: Record<string, unknown>, revision = 1): ProductionSurfaceRowInternal => ({
      sessionId: 'sess_143_unit',
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'config_inspector',
      title: compiled.title,
      publicSnapshot: snapshot,
      state: extractSurfaceState(snapshot),
      revision,
      isActiveStageTab: true,
      displayOrder: 1,
      serverSecrets: compiled.serverSecrets,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    });

    // 1. Check my work on Step 1 -> Step-scoped result saved
    const step1Out = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      surface: makeRow(compiled.createSurfaceMessage, 1),
      submissionId: 'sub_143_step1',
      args: { beatId: 'beat_1_hook_events_and_matchers' },
    });
    const step1Res = step1Out.result as unknown as ConfigValidationResult;
    expect(step1Res.summary).toBe('2 things to fix in this Step');
    expect(step1Res.otherStepDiagnostics).toHaveLength(2);
    expect(step1Out.nextState.validationStale).toBe(false);
    expect(step1Out.nextState.otherStepDiagnostics).toHaveLength(2);
    expect(step1Out.nextState.referenceDiff).toHaveLength(1);

    // 2. Duplicate debounced save with identical file text does NOT mark validationStale
    const sameDraftSnapshot = applyLearnerDraftMerge(step1Out.nextCreateSurfaceMessage, {
      draftFiles: { hooks_config: asset.tabs[0].content },
    });
    const sameDraftState = extractSurfaceState(sameDraftSnapshot);
    expect(sameDraftState.validationStale).toBe(false);
    expect(sameDraftState.highlightLines).toEqual(step1Out.nextState.highlightLines);

    // 3. Editing the file sets validationStale: true and clears highlightLines while keeping list & summary
    const editedContent = asset.tabs[0].content.replace('"BeforeToolCall"', '"PreToolUse"');
    const editedSnapshot = applyLearnerDraftMerge(sameDraftSnapshot, {
      draftFiles: { hooks_config: editedContent },
    });
    const editedState = extractSurfaceState(editedSnapshot);
    expect(editedState.validationStale).toBe(true);
    expect(editedState.highlightLines).toEqual({});
    expect((editedState.diagnostics as unknown[]).length).toBe(2);
    expect(editedState.lastValidation).toBeTruthy();

    // 4. Reset action restores starter content AND clears diagnostics, marks, otherStepDiagnostics, and referenceDiff
    const resetOut = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      surface: makeRow(editedSnapshot, 3),
      submissionId: 'sub_143_reset',
      args: { action: 'reset', activeFileId: 'hooks_config' },
    });
    expect(resetOut.nextState.diagnostics).toEqual([]);
    expect(resetOut.nextState.otherStepDiagnostics).toEqual([]);
    expect(resetOut.nextState.highlightLines).toEqual({});
    expect(resetOut.nextState.referenceDiff).toBeNull();
    expect(resetOut.nextState.lastValidation).toBeNull();
    expect(resetOut.nextState.validationStale).toBe(false);
    expect((resetOut.nextState.draftFiles as Record<string, string>).hooks_config).toBe(
      asset.tabs[0].content
    );
    expect(toPublicProductionSurfaceDto(makeRow(resetOut.nextCreateSurfaceMessage, 4)).state?.lastValidation).toBeNull();
  });

  describe('Real Postgres: Step switch clears results (and going back does not bring them back), reload keeps Check again', () => {
    let db: IsolatedTestDatabase;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t143_cfg_steps');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;

      await runMigrations({ connectionString: db.connectionString });
      await publishRelease({
        dir: LOOK_LOCK_DIR,
        releaseId: 'rel-t143-ll-v1',
        namespace: 'ns-t143-ll-v1',
        actor: 'test',
        databaseUrl: db.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-t143-ll-v1',
        namespace: 'ns-t143-ll-v1',
        actor: 'test',
        databaseUrl: db.connectionString,
      });
    });

    afterAll(async () => {
      await closeDbPools();
      process.env.DATABASE_URL = prevEnv.DATABASE_URL;
      process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
      await db.drop();
    });

    it('clears validation & Reference diff on Step switch while preserving learner edits, and going back stays cleared', async () => {
      const learner = await upsertLearnerByWorkOsUserId(
        'wos_t143_steps_1',
        't143-steps@example.com'
      );

      const started = await startOrResumeLessonSession({
        learnerId: learner.id,
        lessonId: 'topic-3-1-lesson-1',
        deferPreload: true,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      const sessionId = started.context.session.id;

      const cfgSurface = started.context.surfaces.find(
        (s) => s.widgetKind === 'config_inspector'
      );
      expect(cfgSurface).toBeDefined();

      // Run validateConfig on Step 1 via surface-store RPC + save a learner edit
      const { executeAtomicSurfaceRpc, patchProductionSurfaceWithRevision } = await import(
        '@/lib/a2ui/surface-store'
      );

      const rpcRes = await executeAtomicSurfaceRpc({
        sessionId,
        learnerId: learner.id,
        surfaceId: cfgSurface!.surfaceId,
        submissionId: 'sub_pg_step1_check',
        fn: 'validateConfig',
        args: { beatId: 'beat_1_fix_hook_event' },
        startedAtMs: performance.now(),
        execute: (row) =>
          executeDeterministicRpcHandler({
            fn: 'validateConfig',
            surface: row,
            submissionId: 'sub_pg_step1_check',
            args: { beatId: 'beat_1_fix_hook_event' },
          }),
      });
      expect(rpcRes.kind).toBe('executed');
      if (rpcRes.kind !== 'executed') return;
      expect((rpcRes.response.result as ConfigValidationResult).summary).toBe(
        '2 things to fix in this Step'
      );

      // Edit file -> persists validationStale: true ("Check again") across reload!
      const originalContent = (
        (rpcRes.response.surface.state?.tabs as Array<{ id: string; content: string }>)[0]
      ).content;
      const editedContent = originalContent.replace('"BeforeDispatch"', '"PreToolUse"');
      const patchRes = await patchProductionSurfaceWithRevision({
        sessionId,
        surfaceId: cfgSurface!.surfaceId,
        expectedRevision: rpcRes.response.revision,
        computeNext: (current) => {
          const nextSnap = applyLearnerDraftMerge(current.publicSnapshot, {
            draftFiles: { orchard_hooks: editedContent },
            notes: 'Keep this learner note across Step switches',
          });
          return {
            nextCreateSurfaceMessage: nextSnap,
            nextState: extractSurfaceState(nextSnap),
          };
        },
      });
      expect(patchRes.status).toBe('updated');

      // Reload (startOrResumeLessonSession on same Step) -> keeps result & Check again state!
      const reloadedSameStep = await startOrResumeLessonSession({
        learnerId: learner.id,
        sessionId,
        deferPreload: true,
      });
      expect(reloadedSameStep.ok).toBe(true);
      if (!reloadedSameStep.ok) return;
      const reloadedCfg = reloadedSameStep.context.surfaces.find(
        (s) => s.surfaceId === cfgSurface!.surfaceId
      );
      expect(reloadedCfg?.state?.validationStale).toBe(true);
      expect(reloadedCfg?.state?.lastValidation).toBeTruthy();
      expect(reloadedCfg?.state?.highlightLines).toEqual({});

      // Advance to Step 2 -> clears validation results, marks, and Reference diff, keeps learner edits & notes!
      const toStep2 = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId: learner.id,
        mutation: { action: 'advance_beat', beatIndex: 0 },
      });
      expect(toStep2.ok).toBe(true);
      if (!toStep2.ok) return;
      const step2Cfg = toStep2.surfaces?.find((s) => s.surfaceId === cfgSurface!.surfaceId);
      expect(step2Cfg?.state?.lastValidation).toBeNull();
      expect(step2Cfg?.state?.diagnostics).toEqual([]);
      expect(step2Cfg?.state?.otherStepDiagnostics).toEqual([]);
      expect(step2Cfg?.state?.highlightLines).toEqual({});
      expect(step2Cfg?.state?.referenceDiff).toBeNull();
      expect(step2Cfg?.state?.validationStale).toBe(false);
      expect((step2Cfg?.state?.draftFiles as Record<string, string>).orchard_hooks).toBe(
        editedContent
      );
      expect(step2Cfg?.state?.notes).toBe('Keep this learner note across Step switches');

      // Go back to Step 1 -> old results do NOT come back!
      const backToStep1 = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId: learner.id,
        mutation: { action: 'go_to_beat', beatIndex: 0 },
      });
      expect(backToStep1.ok).toBe(true);
      const persistedAfterBack = (await listProductionSurfaces(sessionId)).find(
        (s) => s.surfaceId === cfgSurface!.surfaceId
      );
      expect(persistedAfterBack?.state?.lastValidation).toBeNull();
      expect(persistedAfterBack?.state?.diagnostics).toEqual([]);
      expect(persistedAfterBack?.state?.referenceDiff).toBeNull();
    });
  });
});
