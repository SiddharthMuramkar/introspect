import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { createLabPlayer } from "@/lib/content/qa/rpc-dry-run";
import { WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import { findBestAnswer } from "@/lib/labs/what-if-lab/change-a-fact/evaluate";
import type { ChangeAFactLab } from "@/lib/labs/what-if-lab/change-a-fact/schema";
import { changeAFactForm } from "@/lib/labs/what-if-lab/change-a-fact/server";
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from "@/lib/labs/what-if-lab/change-a-fact/types";

/** Ticket #280: every combination and every round of the lab in `ccdvp-choose-a-team-shape` (2^4). */

type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type Facts = Record<(typeof FACTS)[number], FactState>;

const FACTS = ["fit", "finds", "fixed_order", "names"] as const;
const START: Facts = {
  fit: "start",
  finds: "start",
  fixed_order: "start",
  names: "start",
};
const LETTERS = ["one_agent", "supervisor", "talking_team", "script"];

const asset = WidgetAssetSchema.parse(
  parseYaml(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        "content/courses/ccdv-p/assets/ccdvp-agent-teams/ccdvp_team_shape_facts_lab.yaml",
      ),
      "utf8",
    ),
  ),
);
if (
  asset.widget_kind !== "what_if_lab" ||
  asset.lab.form !== "change_a_fact"
) {
  throw new Error("ccdvp_team_shape_facts_lab is not a change_a_fact lab");
}
const lab: ChangeAFactLab = asset.lab;
const newPlayer = () => createLabPlayer(asset) as unknown as Player;

/** The rule of the Step, in the order of the ticket. The agents' names never decide. */
function expectedBest(facts: Facts): string {
  if (facts.fixed_order === "other") return "script";
  if (facts.fit === "start") return "one_agent";
  if (facts.finds === "other") return "talking_team";
  return "supervisor";
}

const flip = (facts: Facts, id: (typeof FACTS)[number]): Facts => ({
  ...facts,
  [id]: facts[id] === "start" ? "other" : "start",
});

const allCombinations = Array.from({ length: 16 }, (_, bits) =>
  Object.fromEntries(
    FACTS.map((id, i) => [id, bits & (1 << i) ? "other" : "start"]),
  ),
) as Facts[];

/** Plays the first task and all four rounds, up to the free play. */
function playToTheEnd(): Player {
  const player = newPlayer();
  player.act({ type: "click_sentence", sentenceId: "fit" });
  player.act({ type: "next" });
  player.act({ type: "switch_fact", factId: "fit", to: "other" });
  player.act({ type: "next" });
  player.act({ type: "pick_answer", answerId: "supervisor" });
  player.act({ type: "next" });
  player.act({ type: "switch_fact", factId: "finds", to: "other" });
  player.act({ type: "next" });
  player.act({ type: "switch_fact", factId: "fixed_order", to: "other" });
  return player;
}

describe("ccdvp_team_shape_facts_lab: 2 × 2 × 2 × 2 = 16 combinations", () => {
  it("gives the best answer of the rule in every combination, and a reason that fits it", () => {
    const seen = new Map<string, number>();
    for (const facts of allCombinations) {
      const label = JSON.stringify(facts);
      const row = findBestAnswer(lab, facts);
      expect(row.best, label).toBe(expectedBest(facts));
      seen.set(row.best, (seen.get(row.best) ?? 0) + 1);

      // A reason may only speak of a fact that is switched that way
      if (/Names don't change/.test(row.why)) expect(facts.names, label).toBe("other");
      if (/finding (?:changes|in one agent's)|collects the findings|what turned up/.test(row.why)) {
        expect(facts.finds, label).toBe("other");
      }
      if (/don't need each other/.test(row.why)) expect(facts.finds, label).toBe("start");
      if (/same checks|fixed order/.test(row.why)) expect(facts.fixed_order, label).toBe("other");
      if (/One agent (?:reads everything|could read it all)|one agent has them all/.test(row.why)) {
        expect(facts.fit, label).toBe("start");
      }
      expect(findBestAnswer(lab, flip(facts, "names")).best, label).toBe(
        row.best,
      );
    }
    expect(Object.fromEntries(seen)).toEqual({
      one_agent: 4,
      supervisor: 2,
      talking_team: 2,
      script: 8,
    });
  });

  it("opens on one agent, with nothing found and the goal not reached", () => {
    const player = newPlayer();
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe("find");
    expect(player.screen.facts).toBeNull();
    expect(player.screen.bestAnswerId).toBe("one_agent");
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(LETTERS);
    const dryRun = changeAFactForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
  });

  it("accepts exactly the two sentences that decide at the start", () => {
    const accepted: string[] = [];
    for (const sentence of lab.sentences) {
      const player = newPlayer();
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      const id = sentence.id as (typeof FACTS)[number];
      const decides =
        FACTS.includes(id) && expectedBest(flip(START, id)) !== "one_agent";
      expect(player.screen.solved, sentence.id).toBe(decides);
      expect(player.screen.reply?.tone, sentence.id).toBe(
        decides ? "right" : "wrong",
      );
      if (decides) accepted.push(sentence.id);
    }
    expect(accepted).toEqual(["fit", "fixed_order"]);
  });

  it("has one solution in each round, and every reply names the answer that is best then", () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        expect(round.switches).toBe("names");
        const before = expectedBest(facts);
        facts = flip(facts, "names");
        expect(expectedBest(facts)).toBe(before);
        expect(round.reply).toContain(`${letterOf(before)} stays the best`);
        targets.push("trick");
        continue;
      }
      const solutions = FACTS.filter(
        (id) => expectedBest(flip(facts, id)) === round.target,
      );
      expect(solutions, round.target).toHaveLength(1);
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      for (const id of FACTS) {
        const best = expectedBest(flip(facts, id));
        const said = /\b([A-D]) (?:is|becomes|stays) the best answer/.exec(
          round.replies[id],
        );
        expect(said?.[1], `${round.target}/${id}`).toBe(letterOf(best));
      }
      facts = flip(facts, solutions[0]);
      targets.push(round.target);
    }
    expect(targets).toEqual(["supervisor", "trick", "talking_team", "script"]);
  });

  it("reaches the free play, where the player shows the same 16 answers", () => {
    const player = playToTheEnd();
    expect(player.screen.phase).toBe("free");
    expect(player.completed).toBe(true);
    expect(player.screen.summary?.map((entry) => entry.answerId)).toEqual(
      LETTERS,
    );
    for (const facts of allCombinations) {
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: "switch_fact", factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(
        expectedBest(facts),
      );
    }
  });
});

function letterOf(answerId: string): string {
  return "ABCD"[LETTERS.indexOf(answerId)];
}
