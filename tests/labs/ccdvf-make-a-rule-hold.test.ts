import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { createLabPlayer } from "@/lib/content/qa/rpc-dry-run";
import { WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import { evaluateRun } from "@/lib/labs/what-if-lab/guess-and-run/evaluate";
import type { GuessAndRunLab } from "@/lib/labs/what-if-lab/guess-and-run/schema";
import { guessAndRunForm } from "@/lib/labs/what-if-lab/guess-and-run/server";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";

/** #243: every combination of both labs in ccdvf-make-a-rule-hold (Step 1: 12, Step 2: 8). */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Settings = GuessAndRunDraft["settings"];
type Rows = Record<string, boolean>;

const ASSETS_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccdv-f/assets/ccdvf-agent-rules",
);

function openLab(assetId: string) {
  const asset = WidgetAssetSchema.parse(
    parseYaml(
      fs.readFileSync(path.join(ASSETS_DIR, `${assetId}.yaml`), "utf8"),
    ),
  );
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

/** Plays every combination, checks rows, count and goal, and returns the winning settings. */
function playAll(
  assetId: string,
  all: Settings[],
  truth: (settings: Settings) => Rows,
): Settings[] {
  const { lab, newPlayer } = openLab(assetId);
  const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
  expect(dryRun.problems).toEqual([]);
  // The dry run plays each combination once, then one more run.
  expect(dryRun.played).toHaveLength(all.length + 1);

  const winners: Settings[] = [];
  for (const settings of all) {
    const name = `${assetId} ${JSON.stringify(settings)}`;
    const run = evaluateRun(lab, {
      settings,
      guess: "all_three",
      previous: null,
    });
    const player = newPlayer();
    player.act({ type: "run" }, { settings, guess: "all_three" });
    expect(player.screen.run, name).toEqual(run);

    const rows = Object.fromEntries(
      Object.entries(run!.rows).map(([id, row]) => [id, row.right]),
    );
    expect(rows, name).toEqual(truth(settings));
    const passed = Object.values(rows).filter(Boolean).length;
    expect(run!.line, name).toBe(
      passed === 3 ? "All 3 checks passed." : `${passed} of 3 checks passed.`,
    );
    expect(run!.goalReached, name).toBe(passed === 3);
    if (run!.goalReached) winners.push(settings);
  }
  return winners;
}

function openingRows(assetId: string, opening: Settings): Rows {
  const player = openLab(assetId).newPlayer();
  expect(player.draft.settings).toEqual(opening);
  player.act({ type: "run" }, { guess: "all_three" });
  expect(player.completed).toBe(false);
  return Object.fromEntries(
    Object.entries(player.screen.run!.rows).map(([id, row]) => [id, row.right]),
  );
}

describe("ccdvf-make-a-rule-hold Step 1 lab (12 combinations)", () => {
  const LAB = "ccdvf_make_rule_hold_sdk_config_lab";
  const all = ["none", "allowed_only", "tools_list"].flatMap((tools_setting) =>
    ["omitted", "empty"].flatMap((setting_sources) =>
      ["omitted", "cap_20"].map((max_turns) => ({
        tools_setting,
        setting_sources,
        max_turns,
      })),
    ),
  );

  it("opens with one thing wrong: allowedTools takes no tool away", () => {
    const opening = {
      tools_setting: "allowed_only",
      setting_sources: "omitted",
      max_turns: "cap_20",
    };
    expect(openingRows(LAB, opening)).toEqual({
      no_file_changed: false,
      project_hook_ran: true,
      loop_stops_with_subtype: true,
    });
  });

  it("gives the right rows and count for each combination, with one winner", () => {
    expect(all).toHaveLength(12);
    const winners = playAll(LAB, all, (settings) => ({
      no_file_changed: settings.tools_setting === "tools_list",
      project_hook_ran: settings.setting_sources === "omitted",
      loop_stops_with_subtype: settings.max_turns === "cap_20",
    }));
    expect(winners).toEqual([
      {
        tools_setting: "tools_list",
        setting_sources: "omitted",
        max_turns: "cap_20",
      },
    ]);
  });
});

describe("ccdvf-make-a-rule-hold Step 2 lab (8 combinations)", () => {
  const LAB = "ccdvf_make_rule_hold_stop_hook_lab";
  const all = ["prompt_line", "post_tool", "stop_script", "stop_model"].flatMap(
    (rule_place) =>
      [false, true].map((check_active) => ({
        rule_place,
        stop_guard: { check_active },
      })),
  );

  it("opens on a prompt line: the run ends cleanly, but the tests are not certain", () => {
    const opening = {
      rule_place: "prompt_line",
      stop_guard: { check_active: false },
    };
    expect(openingRows(LAB, opening)).toEqual({
      tests_ran: false,
      same_on_ten: false,
      ends_cleanly: true,
    });
  });

  it("gives the right rows and count for each combination, with one winner", () => {
    expect(all).toHaveLength(8);
    const winners = playAll(LAB, all, (settings) => {
      const isStopHook =
        settings.rule_place === "stop_script" ||
        settings.rule_place === "stop_model";
      const { check_active } = settings.stop_guard as { check_active: boolean };
      return {
        tests_ran: settings.rule_place === "stop_script",
        same_on_ten: settings.rule_place === "stop_script",
        ends_cleanly: !isStopHook || check_active,
      };
    });
    expect(winners).toEqual([
      { rule_place: "stop_script", stop_guard: { check_active: true } },
    ]);
  });
});
