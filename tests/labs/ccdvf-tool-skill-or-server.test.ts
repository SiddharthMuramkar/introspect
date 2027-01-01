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
import { conditionHolds, listCombinations } from "@/lib/labs/shared/settings";
import type { LabPlayer } from "@/lib/labs/shared/form";
import type { ChangeAFactLab } from "@/lib/labs/what-if-lab/change-a-fact/schema";
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from "@/lib/labs/what-if-lab/change-a-fact/types";

/** Ticket #239, Lesson "Tool, skill or MCP server?": all 16 combinations of its lab. */

const ASSET_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccdv-f/assets/ccdvf-tools-and-mcp",
);
const FACTS = ["missing", "source", "shared", "size"] as const;
type Fact = (typeof FACTS)[number];
type Facts = Record<Fact, FactState>;

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), "utf8")),
  );
}

function readLab(): ChangeAFactLab {
  const asset = readAsset("ccdvf_choose_s4_four_way_lab");
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "change_a_fact"
  ) {
    throw new Error("not a change_a_fact lab");
  }
  return asset.lab;
}

function play() {
  const asset = readAsset("ccdvf_choose_s4_four_way_lab");
  if (asset.widget_kind !== "what_if_lab") throw new Error("not a What-if Lab");
  return createLabPlayer(asset) as unknown as LabPlayer<
    ChangeAFactScreen,
    ChangeAFactDraft,
    ChangeAFactAction
  >;
}

/** The order of the rules in the ticket, written out apart from the table in the YAML. */
function expectedBest(facts: Facts): string {
  if (facts.missing === "other") return "skill";
  if (facts.source === "other") return "builtin";
  return facts.shared === "other" ? "server" : "custom";
}

const ALL_FACTS = listCombinations(
  FACTS.map((id): [string, string[]] => [id, ["start", "other"]]),
) as Facts[];
const flip = (facts: Facts, id: Fact): Facts => ({
  ...facts,
  [id]: facts[id] === "start" ? "other" : "start",
});

describe("ccdvf_choose_s4_four_way_lab", () => {
  const lab = readLab();

  it("has 16 combinations, each with exactly one best answer that follows the order of the rules", () => {
    expect(ALL_FACTS).toHaveLength(16);
    for (const facts of ALL_FACTS) {
      const rows = lab.results.filter((row) => conditionHolds(row.when, facts));
      expect(rows, JSON.stringify(facts)).toHaveLength(1);
      expect(rows[0].best, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });

  it("never changes the best answer when only the code length changes", () => {
    for (const facts of ALL_FACTS) {
      expect(expectedBest(flip(facts, "size"))).toBe(expectedBest(facts));
    }
  });

  it("opens on a tool of your own and accepts only the sentence about who needs the lookup", () => {
    for (const sentence of lab.sentences) {
      const player = play();
      expect(player.screen.phase).toBe("find");
      expect(player.screen.bestAnswerId).toBe("custom");
      expect(player.completed).toBe(false);
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      expect(player.screen.solved, sentence.id).toBe(sentence.id === "shared");
      expect(player.screen.reply?.text).toBe(sentence.reply);
    }
  });

  it("leaves only B at the deciding sentence when the case is read from the top", () => {
    const read: Partial<Facts> = {};
    const left: string[][] = [];
    for (const id of FACTS) {
      read[id] = "start";
      const open = ALL_FACTS.filter((facts) => conditionHolds(read, facts));
      left.push([...new Set(open.map(expectedBest))].sort());
    }
    expect(left).toEqual([
      ["builtin", "custom", "server"],
      ["custom", "server"],
      ["custom"],
      ["custom"],
    ]);
  });

  it("has one solving switch in every round, and replies name the letter that gets the tag", () => {
    const letters = Object.fromEntries(
      lab.answers.map((answer, i) => [answer.id, String.fromCharCode(65 + i)]),
    );
    expect(letters).toEqual({
      builtin: "A",
      custom: "B",
      skill: "C",
      server: "D",
    });
    let facts: Facts = {
      missing: "start",
      source: "start",
      shared: "start",
      size: "start",
    };
    const solved: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        expect(expectedBest(flip(facts, round.switches as Fact))).toBe(
          expectedBest(facts),
        );
        facts = flip(facts, round.switches as Fact);
        solved.push(`trick:${round.switches}`);
        continue;
      }
      const winners = FACTS.filter(
        (id) => expectedBest(flip(facts, id)) === round.target,
      );
      expect(winners).toHaveLength(1);
      expect(round.task).toContain(` ${letters[round.target]} becomes`);
      for (const id of FACTS.filter((fact) => fact !== winners[0])) {
        const best = expectedBest(flip(facts, id));
        const verb = best === expectedBest(facts) ? "stays" : "tag";
        expect(round.replies[id], id).toContain(verb);
        expect(round.replies[id], id).toMatch(
          new RegExp(`\\b${letters[best]}\\b`),
        );
      }
      facts = flip(facts, winners[0]);
      solved.push(winners[0]);
    }
    expect(solved).toEqual(["shared", "source", "trick:size", "missing"]);
  });

  it("can be played to the end, and free play shows the right answer for all 16 combinations", () => {
    const player = play();
    player.act({ type: "click_sentence", sentenceId: "shared" });
    player.act({ type: "next" });
    player.act({ type: "switch_fact", factId: "size", to: "other" });
    expect(player.screen.solved).toBe(false);
    player.act({ type: "switch_fact", factId: "shared", to: "other" });
    expect(player.screen.bestAnswerId).toBe("server");
    player.act({ type: "next" });
    player.act({ type: "switch_fact", factId: "source", to: "other" });
    expect(player.screen.bestAnswerId).toBe("builtin");
    player.act({ type: "next" });
    expect(player.screen.phase).toBe("trick");
    expect(player.screen.bestAnswerId).toBeNull();
    player.act({ type: "pick_answer", answerId: "builtin" });
    expect(player.screen.bestAnswerId).toBe("builtin");
    expect(player.screen.reply?.tone).not.toBe("wrong");
    player.act({ type: "next" });
    player.act({ type: "switch_fact", factId: "missing", to: "other" });
    expect(player.screen.bestAnswerId).toBe("skill");
    expect(player.screen.phase).toBe("free");
    expect(player.completed).toBe(true);
    expect(player.screen.summary).toHaveLength(4);

    for (const facts of ALL_FACTS) {
      for (const id of FACTS) {
        if (player.screen.facts![id].state !== facts[id]) {
          player.act({ type: "switch_fact", factId: id, to: facts[id] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(
        expectedBest(facts),
      );
    }
  });
});

describe("every widget of the Lesson", () => {
  it("plays through without errors", () => {
    const files = fs
      .readdirSync(ASSET_DIR)
      .filter((f) => f.startsWith("ccdvf_choose_"));
    expect(files).toHaveLength(10);
    for (const file of files) {
      const result = runWidgetAssetQaDryRun(
        readAsset(path.basename(file, ".yaml")),
      );
      expect(result.errors, file).toEqual([]);
      expect(result.ok, file).toBe(true);
    }
  });

  it("gives each problem of the walkthrough one good choice, at a different place", () => {
    const walk = readAsset("ccdvf_choose_s2_knowhow_access");
    if (walk.widget_kind !== "scenario_walkthrough")
      throw new Error("not a walkthrough");
    expect(walk.stages).toHaveLength(2);
    const places = walk.stages.map((stage, i) => {
      const next = walk.stages[i + 1]?.stage_id ?? null;
      expect(stage.choices.map((c) => c.next_stage_id)).toEqual(
        stage.choices.map(() => next),
      );
      expect(stage.choices.filter((c) => c.risk_level === "low")).toHaveLength(
        1,
      );
      return stage.choices.findIndex((c) => c.risk_level === "low");
    });
    expect(new Set(places).size).toBe(2);
  });
});
