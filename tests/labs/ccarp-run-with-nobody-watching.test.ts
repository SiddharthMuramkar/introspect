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
import { conditionHolds, listCombinations } from "@/lib/labs/shared/settings";
import type { ChangeAFactLab } from "@/lib/labs/what-if-lab/change-a-fact/schema";
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from "@/lib/labs/what-if-lab/change-a-fact/types";
import { evaluateRun } from "@/lib/labs/what-if-lab/guess-and-run/evaluate";
import type { GuessAndRunLab } from "@/lib/labs/what-if-lab/guess-and-run/schema";
import { guessAndRunForm } from "@/lib/labs/what-if-lab/guess-and-run/server";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";

/** #270: every combination of both labs in ccarp-run-with-nobody-watching (Step 2: 16, Step 3: 12). */

const ASSETS_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccar-p/assets/ccarp-claude-code-for-teams",
);

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(
      fs.readFileSync(path.join(ASSETS_DIR, `${assetId}.yaml`), "utf8"),
    ),
  );
}

describe("ccarp_unattended_mode_lab (Step 2, 16 combinations)", () => {
  const FACTS = ["person", "commands", "machine", "advice"] as const;
  type Fact = (typeof FACTS)[number];
  type Facts = Record<Fact, FactState>;
  const LETTERS: Record<string, string> = {
    accept_edits: "A",
    auto_mode: "B",
    bypass: "C",
    dont_ask: "D",
  };

  const asset = readAsset("ccarp_unattended_mode_lab");
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "change_a_fact"
  ) {
    throw new Error("not a change_a_fact lab");
  }
  const lab: ChangeAFactLab = asset.lab;
  const play = () =>
    createLabPlayer(asset) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

  /** What can stop a wrong command: a person, a list, a wall, or else a second model. */
  function expectedBest(facts: Facts): string {
    if (facts.person === "start") return "accept_edits";
    if (facts.commands === "start") return "dont_ask";
    return facts.machine === "start" ? "bypass" : "auto_mode";
  }
  const all = listCombinations(
    FACTS.map((id): [string, string[]] => [id, ["start", "other"]]),
  ) as Facts[];
  const flip = (facts: Facts, id: Fact): Facts => ({
    ...facts,
    [id]: facts[id] === "start" ? "other" : "start",
  });

  it("has exactly one best answer for each of the 16 combinations", () => {
    expect(all).toHaveLength(16);
    for (const facts of all) {
      const rows = lab.results.filter((row) => conditionHolds(row.when, facts));
      expect(rows, JSON.stringify(facts)).toHaveLength(1);
      expect(rows[0].best, JSON.stringify(facts)).toBe(expectedBest(facts));
      expect(expectedBest(flip(facts, "advice"))).toBe(rows[0].best);
    }
  });

  it("opens on acceptEdits and accepts only the sentence about Maya", () => {
    expect(
      Object.fromEntries(
        lab.answers.map((a, i) => [a.id, String.fromCharCode(65 + i)]),
      ),
    ).toEqual(LETTERS);
    for (const sentence of lab.sentences) {
      const player = play();
      expect(player.screen.bestAnswerId).toBe("accept_edits");
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      expect(player.screen.solved, sentence.id).toBe(sentence.id === "person");
      expect(player.screen.reply?.text).toBe(sentence.reply);
    }
  });

  it("has one solving switch per round, and each other reply names the letter with the tag", () => {
    let facts: Facts = {
      person: "start",
      commands: "start",
      machine: "start",
      advice: "start",
    };
    const solved: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        const next = flip(facts, round.switches as Fact);
        expect(expectedBest(next)).toBe(expectedBest(facts));
        facts = next;
        solved.push(`trick:${round.switches}`);
        continue;
      }
      const winners = FACTS.filter(
        (id) => expectedBest(flip(facts, id)) === round.target,
      );
      expect(winners).toHaveLength(1);
      expect(round.task).toContain(` ${LETTERS[round.target]} becomes`);
      for (const id of FACTS.filter((fact) => fact !== winners[0])) {
        const best = expectedBest(flip(facts, id));
        const verb = best === expectedBest(facts) ? "stays" : "tag";
        expect(round.replies[id], id).toContain(verb);
        expect(round.replies[id], id).toMatch(
          new RegExp(`\\b${LETTERS[best]}\\b`),
        );
      }
      facts = flip(facts, winners[0]);
      solved.push(winners[0]);
    }
    expect(solved).toEqual(["person", "trick:advice", "commands", "machine"]);
  });
});

describe("ccarp_unattended_helper_lab (Step 3, 12 combinations)", () => {
  type Player = LabPlayer<
    GuessAndRunScreen,
    GuessAndRunDraft,
    GuessAndRunAction
  >;
  const asset = readAsset("ccarp_unattended_helper_lab");
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error("not a guess_and_run lab");
  }
  const lab: GuessAndRunLab = asset.lab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;

  const all = ["ask_first", "bypass"].flatMap((main_mode) =>
    ["left_out", "dont_ask"].flatMap((helper_mode) =>
      ["every_tool", "three_tools", "with_bash"].map((helper_tools) => ({
        main_mode,
        helper_mode,
        helper_tools,
      })),
    ),
  );

  /** Works out each row from the documented rules, apart from the table in the YAML. */
  function truth(s: (typeof all)[number]): Record<string, boolean> {
    // bypassPermissions in the main session overrides the helper's mode. Otherwise its own counts.
    const mode =
      s.main_mode === "bypass"
        ? "bypass"
        : s.helper_mode === "dont_ask"
          ? "dont_ask"
          : "ask_first";
    const hasEdit = s.helper_tools === "every_tool";
    const hasBash = s.helper_tools !== "three_tools";
    return {
      no_edit_tool: !(hasEdit && mode === "bypass"),
      // The allow rule for composer commands lets the change through in every mode.
      no_bash_change: !hasBash,
      no_waiting: !((hasEdit || hasBash) && mode === "ask_first"),
    };
  }

  it("opens with a helper whose own dontAsk is ignored", () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      main_mode: "bypass",
      helper_mode: "dont_ask",
      helper_tools: "every_tool",
    });
    player.act({ type: "run" }, { guess: "all_three" });
    expect(player.completed).toBe(false);
    expect(player.screen.run?.rows.no_edit_tool.right).toBe(false);
  });

  it("gives the right rows and count for all 12, and only the three-tool list wins", () => {
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(all).toHaveLength(12);
    // The dry run plays each combination once, then one more run.
    expect(dryRun.played).toHaveLength(all.length + 1);

    const winners: typeof all = [];
    for (const settings of all) {
      const name = JSON.stringify(settings);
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
    expect(winners).toEqual(
      all.filter((settings) => settings.helper_tools === "three_tools"),
    );
  });
});

describe("widgets of ccarp-run-with-nobody-watching", () => {
  it.each([
    "ccarp_unattended_mode_check",
    "ccarp_unattended_mode_lab",
    "ccarp_unattended_helper_lab",
    "ccarp_unattended_guard_walk",
  ])("%s passes the dry run", (assetId) => {
    const result = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("offers one best choice in each of the three decisions", () => {
    const walk = readAsset("ccarp_unattended_guard_walk");
    if (walk.widget_kind !== "scenario_walkthrough") throw new Error("kind");
    expect(walk.stages).toHaveLength(3);
    for (const stage of walk.stages) {
      const best = stage.choices.filter((c) => c.risk_level === "low");
      expect(best, stage.stage_id).toHaveLength(1);
    }
  });
});
