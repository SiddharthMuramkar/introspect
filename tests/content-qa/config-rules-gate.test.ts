import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import type { ConfigInspectorAsset } from '@/lib/content/qa/config-rules-check';
import { runDraftPrQaOnLoadedRelease } from '@/lib/content/qa/validator';
import { ConfigValidationRuleSchema } from '@/lib/content/schemas';

describe('Config exercise rules in the full validator (#107)', () => {
  let content: LoadedContentRelease;
  beforeAll(async () => {
    content = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content'),
      publicOnly: true,
      requireApprovals: false,
    });
  });

  /** Runs the validator on the public Course after `change` edits its config exercises. */
  function codesAfter(change: (exercises: ConfigInspectorAsset[]) => void) {
    const loaded = structuredClone(content);
    change(
      loaded.lessons.flatMap((l) =>
        l.assets.flatMap(({ asset }) => (asset.widget_kind === 'config_inspector' ? [asset] : []))
      )
    );
    const report = runDraftPrQaOnLoadedRelease(loaded, { publicOnly: true });
    const rulesOnly = (codes: { code: string; targetId?: string }[]) =>
      codes.filter((f) => f.code.startsWith('CONFIG_VALIDATION_RULES')).map((f) => f.targetId);
    return {
      ok: report.ok,
      blockers: rulesOnly(report.blockers),
      warnings: rulesOnly(report.warnings),
    };
  }

  it('passes the public Course as authored', () => {
    expect(codesAfter(() => {})).toEqual({ ok: true, blockers: [], warnings: [] });
  });

  it('blocks when one exercise has no rules, or its starting files already pass', () => {
    let id = '';
    const noRules = codesAfter(([first]) => {
      id = first.asset_id;
      first.validation_rules = [];
    });
    expect(noRules).toEqual({ ok: false, blockers: [id], warnings: [] });

    const starterPasses = codesAfter(([first]) => {
      first.tabs = first.tabs.map((tab) => ({
        ...tab,
        content: tab.reference_content ?? first.reference_solution?.[tab.id] ?? tab.content,
      }));
    });
    expect(starterPasses).toEqual({ ok: false, blockers: [id], warnings: [] });
  });

  it('only warns when no exercise has rules, so content from before #107 still validates', () => {
    const result = codesAfter((exercises) => {
      for (const exercise of exercises) exercise.validation_rules = [];
    });
    expect(result.ok).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.warnings).toHaveLength(11);
  });

  it('rejects a rule with a broken pattern, or one that can never fail', () => {
    const base = { id: 'r1', message: 'Something is missing.' };
    const accepts = (rule: object) => ConfigValidationRuleSchema.safeParse({ ...base, ...rule }).success;
    expect(accepts({ type: 'value_absent', pattern: 'a(b' })).toBe(false);
    expect(accepts({ type: 'value_absent' })).toBe(false);
    expect(accepts({ type: 'value_absent', pattern: 'a(b)' })).toBe(true);
  });
});
