import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { loadContentRelease } from '@/lib/content/loader';
import { getPublicLesson } from '@/lib/content/projections';
import { ConceptCheckAssetSchema } from '@/lib/content/schemas';
import { validateContentRelease } from '@/lib/content/qa/validator';

function readLesson111TwinYaml(index: 1 | 2 | 3): Record<string, unknown> {
  return parseYaml(
    fs.readFileSync(
      path.join(
        process.cwd(),
        `content/assets/domain-1/asset_d1_t1_l1_quiz_${index}_twin.yaml`
      ),
      'utf8'
    )
  ) as Record<string, unknown>;
}

describe('quiz twin ConceptCheck schema and release rules (#184)', () => {
  it('keeps twin_of_asset_id optional with no default injected when omitted', () => {
    const baseQuiz = parseYaml(
      fs.readFileSync(
        path.join(process.cwd(), 'content/assets/domain-1/asset_d1_t1_l1_quiz_1.yaml'),
        'utf8'
      )
    ) as Record<string, unknown>;

    const parsed = ConceptCheckAssetSchema.parse(baseQuiz);
    expect('twin_of_asset_id' in parsed).toBe(false);
    expect(parsed.twin_of_asset_id).toBeUndefined();

    const parsedTwin = ConceptCheckAssetSchema.parse(readLesson111TwinYaml(1));
    expect(parsedTwin.twin_of_asset_id).toBe('asset_d1_t1_l1_quiz_1');
  });

  it('loads all 3 Lesson 1.1.1 twin assets referencing unique quiz parents', async () => {
    const release = await loadContentRelease({
      dir: path.join(process.cwd(), 'content'),
      publicOnly: true,
    });
    const lesson111 = release.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1');
    expect(lesson111).toBeDefined();

    const twins = lesson111!.assets
      .map((a) => a.asset)
      .filter((a) => a.widget_kind === 'concept_check' && a.twin_of_asset_id);

    expect(twins).toHaveLength(3);
    const parentIds = twins.map((t) =>
      t.widget_kind === 'concept_check' ? t.twin_of_asset_id : undefined
    );
    expect(new Set(parentIds)).toEqual(
      new Set([
        'asset_d1_t1_l1_quiz_1',
        'asset_d1_t1_l1_quiz_2',
        'asset_d1_t1_l1_quiz_3',
      ])
    );

    const quizIds = new Set(lesson111!.lesson.quiz_asset_ids ?? []);
    const widgetIds = new Set(lesson111!.lesson.widget_asset_ids);
    const beatAssetIds = new Set(lesson111!.lesson.teaching_beats.flatMap((b) => b.asset_ids));

    for (const twin of twins) {
      expect(twin.widget_kind).toBe('concept_check');
      if (twin.widget_kind !== 'concept_check') continue;
      expect(quizIds.has(twin.asset_id)).toBe(false);
      expect(widgetIds.has(twin.asset_id)).toBe(false);
      expect(beatAssetIds.has(twin.asset_id)).toBe(false);
      expect(twin.check_kind).toBe('single_choice');
      expect(twin.options).toHaveLength(4);
      expect(twin.server_only.correct_option_ids).toHaveLength(1);
    }
  });

  it('rejects malformed twin cross-references and #185 length cap violations', async () => {
    const tmpDir = fs.mkdtempSync(path.join('/tmp', 'introspect-spec5-twin-test-'));
    try {
      const copyDir = (src: string, dest: string) => {
        fs.mkdirSync(dest, { recursive: true });
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
          const from = path.join(src, entry.name);
          const to = path.join(dest, entry.name);
          if (entry.isDirectory()) copyDir(from, to);
          else fs.copyFileSync(from, to);
        }
      };
      copyDir(path.join(process.cwd(), 'content/fixtures/look-lock'), tmpDir);

      // Copy a valid single_choice quiz and adapt as a twin referencing asset_ll_d1_quiz_1
      const baseQuiz = parseYaml(
        fs.readFileSync(path.join(tmpDir, 'assets/asset_ll_d1_quiz_1.yaml'), 'utf8')
      ) as Record<string, unknown>;
      const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
      const manifestObj = parseYaml(fs.readFileSync(manifestPath, 'utf8')) as {
        widget_assets: string[];
      };
      manifestObj.widget_assets = manifestObj.widget_assets.filter((relPath) => {
        const abs = path.join(tmpDir, relPath);
        if (!fs.existsSync(abs)) return false;
        const raw = parseYaml(fs.readFileSync(abs, 'utf8')) as { twin_of_asset_id?: string };
        if (raw?.twin_of_asset_id) {
          fs.unlinkSync(abs);
          return false;
        }
        return true;
      });
      manifestObj.widget_assets.push('assets/asset_ll_d1_quiz_1_twin.yaml');
      fs.writeFileSync(manifestPath, stringifyYaml(manifestObj), 'utf8');

      // 1) Prompt over 82 words -> QUIZ_TWIN_LENGTH_EXCEEDED
      const longTwin = {
        ...baseQuiz,
        asset_id: 'asset_ll_d1_quiz_1_twin',
        check_id: 'chk_ll_d1_quiz_1_twin',
        twin_of_asset_id: 'asset_ll_d1_quiz_1',
        prompt_markdown: Array.from({ length: 85 }, () => 'word').join(' '),
      };
      fs.writeFileSync(
        path.join(tmpDir, 'assets/asset_ll_d1_quiz_1_twin.yaml'),
        JSON.stringify(longTwin, null, 2)
      );

      const lengthReport = await validateContentRelease({
        publicDir: tmpDir,
        publicOnly: true,
      });
      expect(
        lengthReport.blockers.some((f) => f.code === 'QUIZ_TWIN_LENGTH_EXCEEDED')
      ).toBe(true);

      // 2) Duplicate/wrong parent -> loader rejects
      const badParentTwin = {
        ...baseQuiz,
        asset_id: 'asset_ll_d1_quiz_1_twin',
        check_id: 'chk_ll_d1_quiz_1_twin',
        twin_of_asset_id: 'asset_ll_d1_diagram',
      };
      fs.writeFileSync(
        path.join(tmpDir, 'assets/asset_ll_d1_quiz_1_twin.yaml'),
        JSON.stringify(badParentTwin, null, 2)
      );
      await expect(
        loadContentRelease({ dir: tmpDir, publicOnly: true })
      ).rejects.toThrow(/quiz_asset_ids|twin/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('hides twin assets from getPublicLesson payloads', async () => {
    const fakeDb = {
      async query(sql: string) {
        if (sql.includes('FROM active_release')) {
          return { rows: [{ content_release_id: 'rel-1', pinecone_namespace: 'ns-1' }] };
        }
        if (sql.includes('FROM lessons')) {
          return {
            rows: [
              {
                lesson_id: 'topic-1-1-lesson-1',
                topic_id: 'topic-1-1',
                title: 'Lesson 1',
                learner_title: 'Lesson 1',
                slug: 'lesson-1',
                display_order: 1,
                is_lab: false,
                content_sha256: 'abc',
                blueprint_json: {
                  teaching_beats: [{ beat_id: 'beat_1', title: 'Step 1', asset_ids: [] }],
                  quiz_asset_ids: ['q1'],
                },
                lesson_refs_json: [],
                assets_json: [
                  {
                    asset_id: 'q1',
                    widget_kind: 'concept_check',
                    title: 'Quiz 1',
                    content_sha256: 'h1',
                    display_order: 1,
                    asset_json: { asset_id: 'q1', widget_kind: 'concept_check', options: [] },
                    source_refs: [],
                  },
                  {
                    asset_id: 'q1_twin',
                    widget_kind: 'concept_check',
                    title: 'Twin 1',
                    content_sha256: 'h2',
                    display_order: 2,
                    asset_json: {
                      asset_id: 'q1_twin',
                      widget_kind: 'concept_check',
                      twin_of_asset_id: 'q1',
                      options: [],
                    },
                    source_refs: [],
                  },
                ],
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const lesson = await getPublicLesson(
      fakeDb as never,
      'topic-1-1-lesson-1',
      'rel-1'
    );
    expect(lesson).not.toBeNull();
    expect(lesson!.widgetAssets.map((a) => a.assetId)).toEqual(['q1']);
  });
});
