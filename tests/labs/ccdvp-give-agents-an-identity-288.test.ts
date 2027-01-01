import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import {
  createLabPlayer,
  runWidgetAssetQaDryRun,
} from "@/lib/content/qa/rpc-dry-run";
import {
  WidgetAssetSchema,
  type WidgetAssetDocument,
} from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import { evaluateRun } from "@/lib/labs/what-if-lab/guess-and-run/evaluate";
import type { GuessAndRunLab } from "@/lib/labs/what-if-lab/guess-and-run/schema";
import { guessAndRunForm } from "@/lib/labs/what-if-lab/guess-and-run/server";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";

/** #288: every combination (3 x 3 x 3 = 27) of the lab in Step 2, and every choice of Step 3. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccdv-p/assets/ccdvp-security",
);

const TRUST = ["each_repo", "this_repo", "this_main"] as const;
const RIGHTS = ["manage", "workspace", "call_claude"] as const;
const OLD_KEY = ["in_ci", "out_of_ci", "deleted"] as const;

function readAsset(name: string): WidgetAssetDocument {
  const file = path.join(ASSET_DIR, `ccdvp_identity_${name}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, "utf8")));
}

function openLab() {
  const asset = readAsset("short_lived_pass");
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error("Expected a guess_and_run lab");
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

const allSettings = () =>
  TRUST.flatMap((trust) =>
    RIGHTS.flatMap((rights) =>
      OLD_KEY.map((old_key) => ({ trust, rights, old_key })),
    ),
  );

function readCheck(name: string) {
  const asset = readAsset(name);
  if (asset.widget_kind !== "concept_check")
    throw new Error(`${name} is not a question`);
  const right = new Set(asset.server_only.correct_option_ids);
  return {
    asset,
    right: asset.options
      .filter((o) => right.has(o.option_id))
      .map((o) => o.label),
    wrong: asset.options
      .filter((o) => !right.has(o.option_id))
      .map((o) => o.label),
  };
}

describe("ccdvp-give-agents-an-identity Step 2 lab (27 combinations)", () => {
  it("plays every combination in the dry run without a problem", () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(27);
    expect(dryRun.played).toHaveLength(27 + 1);
  });

  it("opens with a job that works, while the old key hides four faults", () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      trust: "this_repo",
      rights: "manage",
      old_key: "in_ci",
    });
    player.act({ type: "run" }, { guess: "new_pass" });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(run.line).toBe("It used the old key. Checks that go right: 1 of 5.");
    expect(
      Object.fromEntries(
        Object.entries(run.rows).map(([id, row]) => [id, row.right]),
      ),
    ).toEqual({
      main_job: true,
      pull_request: false,
      copied_pass: false,
      old_copy: false,
      usage_name: false,
    });
  });

  it("gives the right rows, line and goal for each combination, with one winner", () => {
    const { lab, newPlayer } = openLab();
    const winners: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, {
        settings,
        guess: "old_one",
        previous: null,
      })!;
      const player = newPlayer();
      player.act({ type: "run" }, { settings, guess: "old_one" });
      expect(player.screen.run, name).toEqual(run);

      const { trust, rights, old_key } = settings;
      const keyWins = old_key === "in_ci";
      const passWorks = !keyWins && rights !== "manage";
      const expected = {
        main_job: keyWins || passWorks,
        pull_request: !keyWins && trust === "this_main",
        copied_pass: rights === "call_claude",
        old_copy: old_key === "deleted",
        usage_name: passWorks && trust === "this_main",
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run.rows[row].right, `${name} ${row}`).toBe(right);
      }

      const used = keyWins
        ? "It used the old key."
        : passWorks
          ? "It used the new pass."
          : "It stopped with an error.";
      const count = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(
        `${used} Checks that go right: ${count} of 5.`,
      );
      expect(run.goalReached, name).toBe(count === 5);
      if (run.goalReached) winners.push(settings);

      // A 403 is a right that is missing, and a 401 is a pass that was never given out.
      expect(run.rows.main_job.text.includes("403"), name).toBe(
        !keyWins && !passWorks,
      );
      expect(run.rows.pull_request.text.includes("401"), name).toBe(
        expected.pull_request,
      );
    }

    expect(winners).toEqual([
      { trust: "this_main", rights: "call_claude", old_key: "deleted" },
    ]);
  });

  it("keeps one-line rows, so that the widget stays inside its height budget", () => {
    const { lab } = openLab();
    expect(lab.rows).toHaveLength(5);
    for (const row of lab.rows) expect(row.detail).toBeUndefined();
  });
});

describe("ccdvp-give-agents-an-identity: other widgets", () => {
  it("has three decisions in Step 3, each with one safe choice", () => {
    const walk = readAsset("keys_out_of_reach");
    if (walk.widget_kind !== "scenario_walkthrough")
      throw new Error("Expected a walkthrough");
    expect(walk.stages).toHaveLength(3);
    walk.stages.forEach((stage, i) => {
      const next = walk.stages[i + 1]?.stage_id ?? null;
      expect(stage.choices).toHaveLength(3);
      expect(stage.choices!.filter((c) => c.risk_level === "low")).toHaveLength(
        1,
      );
      for (const choice of stage.choices!) {
        expect(choice.next_stage_id, choice.choice_id).toBe(next);
        expect(choice.tradeoff_note, choice.choice_id).toBeTruthy();
      }
    });
  });

  it.each([
    "who_it_acts_as",
    "short_lived_pass",
    "keys_out_of_reach",
    "useful_record",
  ])("plays %s through the widget actions", (name) => {
    const result = runWidgetAssetQaDryRun(readAsset(name));
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("asks for exactly three things in Step 4 and two changes in Quiz 3", () => {
    expect(readCheck("useful_record").asset.pick_count).toBe(3);
    expect(readCheck("useful_record").right).toHaveLength(3);
    expect(readCheck("quiz_3").asset.pick_count).toBe(2);
    expect(readCheck("quiz_3").right).toHaveLength(2);
  });

  it("offers the same kinds of change in each quiz and its twin, with another right one", () => {
    const quiz2 = readCheck("quiz_2");
    const twin2 = readCheck("quiz_2_twin");
    expect([...twin2.right, ...twin2.wrong].sort()).toEqual(
      [...quiz2.right, ...quiz2.wrong].sort(),
    );
    expect(quiz2.wrong).toContain(twin2.right[0]);
    expect(twin2.wrong).toContain(quiz2.right[0]);

    expect(readCheck("quiz_1").wrong).toContain(
      "As the person who runs the agent, with a personal key",
    );
    expect(readCheck("quiz_1_twin").right).toEqual([
      "As the person who runs the tool, with a personal key",
    ]);
    expect(readCheck("quiz_3").wrong).toContain(
      readCheck("quiz_3_twin").right[0],
    );
  });
});
