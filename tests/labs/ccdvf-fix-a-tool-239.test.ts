import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/** Every combination of the labs in the Lesson `ccdvf-fix-a-tool` (#239), and each walkthrough path. */

const ASSET_DIR = 'content/courses/ccdv-f/assets/ccdvf-tools-and-mcp';
const PERMIT_LAB = 'ccdvf_fix_tool_s1_permit_lab';
const BIKE_LAB = 'ccdvf_fix_tool_s2_bike_reply';
const SHOP_JOBS = 'ccdvf_fix_tool_s4_shop_jobs';

function readAsset(assetId: string): WidgetAssetDocument {
  const file = path.resolve(process.cwd(), ASSET_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

const openPermitLab = () =>
  createLabPlayer(readAsset(PERMIT_LAB) as LabAsset) as unknown as LabPlayer<
    GuessAndRunScreen,
    GuessAndRunDraft,
    GuessAndRunAction
  >;
const openBikeLab = () =>
  createLabPlayer(readAsset(BIKE_LAB) as LabAsset) as unknown as LabPlayer<
    SizeScreen,
    SizeDraft,
    SizeAction
  >;

/** All on and off settings of the given ticks. */
function tickSets<Id extends string>(ids: readonly Id[]): Record<Id, boolean>[] {
  return Array.from(
    { length: 2 ** ids.length },
    (_, n) =>
      Object.fromEntries(ids.map((id, bit) => [id, Boolean(n & (1 << bit))])) as Record<Id, boolean>
  );
}

const CHANGES = tickSets(['format_example', 'not_name', 'ask_missing', 'error_format']);
const FIELDS = tickSets(['readable_name', 'booking_id', 'internal_codes', 'full_history']);
const LONG_LIST = ['send_all', 'cut_silently', 'cut_with_hint'] as const;
const BIKE_COMBINATIONS = FIELDS.flatMap((fields) =>
  LONG_LIST.map((longList) => ({ fields, longList }))
);

describe('ccdvf-fix-a-tool: the permit lab', () => {
  it('passes the generic dry run', () => {
    expect(runWidgetAssetQaDryRun(readAsset(PERMIT_LAB), 'ccdvf-d8').errors).toEqual([]);
  });

  it('opens with four empty boxes, and that state helps no driver', () => {
    const player = openPermitLab();
    expect(player.draft.settings).toEqual({
      changes: { format_example: false, not_name: false, ask_missing: false, error_format: false },
    });
    player.act({ type: 'run' }, { guess: 'guess_none' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(Object.values(run.rows).map((row) => row.right)).toEqual([false, false, false]);
    expect(run.rows.gives_name_only.text).toContain('Claude sends `Samira Patel`');
  });

  it.each(CHANGES)('gives each driver the right result for %o', (changes) => {
    const { format_example, not_name, ask_missing, error_format } = changes;
    const player = openPermitLab();
    player.act({ type: 'run' }, { settings: { changes }, guess: 'guess_some' });
    const { rows, line, why, goalReached } = player.screen.run!;

    expect(rows.gives_number.right).toBe(format_example);
    expect(rows.gives_number.text).toContain(
      format_example ? 'Claude sends `PRM-482910`' : 'Claude sends `482910`'
    );
    expect(rows.gives_name_only.right).toBe(not_name && ask_missing);
    expect(rows.gives_name_only.text).toContain(
      !not_name
        ? 'Claude sends `Samira Patel`'
        : ask_missing
          ? 'Claude makes no call yet'
          : format_example
            ? 'Claude invents `PRM-000000`'
            : 'Claude invents `PRM-1`'
    );
    // The sentence "ask for it" alone changes nothing, so the reply says why.
    expect(rows.gives_name_only.text.includes("so Claude doesn't ask")).toBe(
      ask_missing && !not_name
    );
    expect(rows.mistypes_number.right).toBe(format_example && error_format);

    const right = Object.values(rows).filter((row) => row.right).length;
    expect(line).toContain(['No driver', 'One of three', 'Two of three', 'All three'][right]);
    // Without a right reply, the explanation fits what Claude read: no error, or an error too late.
    if (right === 0) {
      expect(why).toContain(error_format ? 'only after a bad call' : 'never sees your code');
    }
    expect(goalReached).toBe(Object.values(changes).every(Boolean));
  });
});

describe('ccdvf-fix-a-tool: the bike reply lab', () => {
  const send = (settings: SizeDraft['settings']) => {
    const player = openBikeLab();
    player.act({ type: 'send' }, { settings });
    const { screen, draft } = player;
    return { reply: screen.reply!, tokens: buildSizeRequest(screen, draft).totalTokens };
  };
  const RIGHT_CALL = /"open_booking", "input": \{ "booking_id": "B-7314" \}/;

  it('passes the generic dry run', () => {
    expect(runWidgetAssetQaDryRun(readAsset(BIKE_LAB), 'ccdvf-d8').errors).toEqual([]);
  });

  it('opens with a crowded reply without an ID, so Claude makes one up', () => {
    const { settings } = openBikeLab().draft;
    expect(settings).toEqual({
      fields: { readable_name: false, booking_id: false, internal_codes: true, full_history: true },
      long_list: 'send_all',
    });
    const { reply, tokens } = send(settings);
    expect(reply.code).toContain('"BK-1001"');
    expect(reply.why).toContain('made one up');
    expect(tokens).toBeGreaterThan(100_000);
  });

  it.each(BIKE_COMBINATIONS)('replies correctly for $fields and $longList', ({ fields, longList }) => {
    const { reply, tokens } = send({ fields, long_list: longList });
    const message = JSON.parse(reply.code) as { role: string; content: unknown[] };
    expect(message.role).toBe('assistant');
    expect(message.content).toHaveLength(1);

    const opensRightBooking =
      fields.readable_name && fields.booking_id && longList !== 'cut_silently';
    expect(RIGHT_CALL.test(reply.code)).toBe(opensRightBooking);
    expect((reply.addedParts ?? []).length).toBe(
      opensRightBooking && longList === 'cut_with_hint' ? 2 : 0
    );
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThanOrEqual(200_000);
  });

  it('has one smallest reply that opens the right booking', () => {
    const working = BIKE_COMBINATIONS.map(({ fields, longList }) => ({
      fields,
      longList,
      ...send({ fields, long_list: longList }),
    }))
      .filter(({ reply }) => RIGHT_CALL.test(reply.code))
      .sort((a, b) => a.tokens - b.tokens);

    expect(working).toHaveLength(8);
    expect(working[0]).toMatchObject({
      fields: { readable_name: true, booking_id: true, internal_codes: false, full_history: false },
      longList: 'cut_with_hint',
    });
    expect(working[0].tokens).toBeLessThan(working[1].tokens);
    expect(working.filter(({ reply }) => reply.why.includes('smallest reply'))).toHaveLength(1);
  });
});

describe('ccdvf-fix-a-tool: the shop jobs', () => {
  const asset = readAsset(SHOP_JOBS);
  if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Expected a walkthrough');
  const { stages } = asset;

  it('passes the generic dry run', () => {
    expect(runWidgetAssetQaDryRun(asset, 'ccdvf-d8').errors).toEqual([]);
  });

  it('lets all 27 paths reach the end after three decisions', () => {
    const walk = (stageId: string | null | undefined): number[] => {
      if (!stageId) return [0];
      const stage = stages.find((item) => item.stage_id === stageId)!;
      return stage.choices.flatMap((choice) => walk(choice.next_stage_id).map((n) => n + 1));
    };
    expect(walk(stages[0].stage_id)).toEqual(Array(27).fill(3));
  });

  it('has a different best way for each job, and shows rounds or result for each choice', () => {
    const best = stages.map((stage) =>
      stage.choices.filter((choice) => choice.risk_level === 'low').map((choice) => choice.choice_id)
    );
    expect(best).toEqual([
      ['choice_stores_side_by_side'],
      ['choice_order_one_by_one'],
      ['choice_catalog_script'],
    ]);
    for (const choice of stages.flatMap((stage) => stage.choices)) {
      expect(choice.consequence_markdown).toMatch(/^(\d+ rounds?|A few rounds|No result)\b/);
    }
  });
});
