import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DraftConflictBanner } from '@/components/a2ui/DraftConflictBanner';
import { CCAF_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { executeAtomicSurfaceRpc } from '@/lib/a2ui/surface-store';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

describe('Conflict banner & dryRun config validation (#151)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const origDbUrl = process.env.DATABASE_URL;
  const origDbUnpooled = process.env.DATABASE_URL_UNPOOLED;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('conflict_dryrun_151');
    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel_conflict_151',
      namespace: 'ns_conflict_151',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel_conflict_151',
      namespace: 'ns_conflict_151',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = origDbUrl;
    process.env.DATABASE_URL_UNPOOLED = origDbUnpooled;
    await pool?.end();
    await db?.drop();
  });

  it('renders DraftConflictBanner with exact learner copy and zero internal field names/values', () => {
    const lessonHtml = renderToStaticMarkup(
      React.createElement(DraftConflictBanner, {
        surfaceId: 'stage_cfg',
        variant: 'lesson',
        onKeepLocal: () => {},
        onUseOther: () => {},
      })
    );
    expect(lessonHtml).toContain('You changed this in another tab or on another computer.');
    expect(lessonHtml).toContain(
      'The version you see here isn&#x27;t saved yet. Choose which one to keep.'
    );
    expect(lessonHtml).toContain('Keep this version');
    expect(lessonHtml).toContain('Use the other version');
    expect(lessonHtml.indexOf('Keep this version')).toBeLessThan(
      lessonHtml.indexOf('Use the other version')
    );
    expect(lessonHtml).toContain('class="btn-secondary"');
    expect(lessonHtml).toContain('class="btn-quiet"');
    expect(lessonHtml).not.toContain('class="btn-primary"');
    expect(lessonHtml).not.toContain('Draft conflict detected');
    expect(lessonHtml).not.toContain('draftFiles');

    const debriefHtml = renderToStaticMarkup(
      React.createElement(DraftConflictBanner, {
        surfaceId: 'stage_cfg',
        variant: 'debrief',
        onKeepLocal: () => {},
        onUseOther: () => {},
      })
    );
    expect(debriefHtml).toContain('You changed this in another tab or on another computer.');
    expect(debriefHtml).toContain('class="btn-secondary"');
    expect(debriefHtml).toContain('class="btn-quiet"');
  });

  it('validates screen text in dryRun mode without modifying saved files, revision, or submissions', async () => {
    const learnerRes = await pool.query<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ($1, $2)
       RETURNING id`,
      ['workos_dryrun_151', 'dryrun151@example.com']
    );
    const learnerId = learnerRes.rows[0].id;

    const sessionRes = await pool.query<{ id: string }>(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace
       )
       VALUES ('sess_dryrun_151', $1, 'lesson', 'topic-1-3-lesson-3', 'rel_conflict_151', 'ns_conflict_151')
       RETURNING id`,
      [learnerId]
    );
    const sessionId = sessionRes.rows[0].id;

    const initialSnapshot = {
      version: '1.0',
      createSurface: {
        surfaceId: 'stage_cfg_151',
        catalogId: CCAF_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: 'ConfigInspector',
            title: 'Settings',
            statePath: '/configInspector',
          },
        ],
        dataModel: {
          configInspector: {
            tabs: [
              {
                id: 'settings_json',
                label: 'settings.json',
                filePath: '.claude/settings.json',
                format: 'settings_json',
                content: '{"hooks":{}}',
              },
            ],
            draftFiles: {
              settings_json: '{"permissions":{"allow":["Read"]}}',
            },
            activeFileId: 'settings_json',
          },
        },
      },
    };

    await pool.query(
      `INSERT INTO surfaces (
         session_id, surface_id, placement, widget_kind, title,
         public_snapshot_json, state_json, revision, is_active_stage_tab, display_order
       )
       VALUES ($1, 'stage_cfg_151', 'stage', 'config_inspector', 'Settings', $2, $3, 4, true, 0)`,
      [
        sessionId,
        JSON.stringify(initialSnapshot),
        JSON.stringify(initialSnapshot.createSurface.dataModel.configInspector),
      ]
    );

    const outcome = await executeAtomicSurfaceRpc({
      sessionId,
      learnerId,
      surfaceId: 'stage_cfg_151',
      submissionId: 'sub_dryrun_151',
      fn: 'validateConfig',
      args: {
        files: { settings_json: '{ invalid json' },
        activeFileId: 'settings_json',
        dryRun: true,
      },
      dryRun: true,
      startedAtMs: performance.now(),
      execute: (surfaceRow) =>
        executeDeterministicRpcHandler({
          fn: 'validateConfig',
          surface: surfaceRow,
          submissionId: 'sub_dryrun_151',
          args: {
            files: { settings_json: '{ invalid json' },
            activeFileId: 'settings_json',
            dryRun: true,
          },
        }),
    });

    expect(outcome.kind).toBe('executed');
    if (outcome.kind === 'executed') {
      const result = outcome.response.result as { valid: boolean; diagnostics: unknown[] };
      expect(result.valid).toBe(false);
      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(outcome.response.revision).toBe(4);
    }

    const afterSurface = await pool.query<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, 'stage_cfg_151']
    );
    expect(Number(afterSurface.rows[0].revision)).toBe(4);
    const savedState = JSON.parse(afterSurface.rows[0].state_json) as {
      draftFiles: Record<string, string>;
      lastValidation?: unknown;
    };
    expect(savedState.draftFiles.settings_json).toBe('{"permissions":{"allow":["Read"]}}');
    expect(savedState.lastValidation).toBeUndefined();

    const subCount = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM submissions WHERE session_id = $1`,
      [sessionId]
    );
    expect(Number(subCount.rows[0].cnt)).toBe(0);
  });
});
