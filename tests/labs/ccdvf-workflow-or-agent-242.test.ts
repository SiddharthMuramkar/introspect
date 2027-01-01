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

/** Ticket #242: every combination and every round of the lab in `ccdvf-workflow-or-agent` (2^4). */

type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type Facts = Record<(typeof FACTS)[number], FactState>;

const FACTS = ["steps", "research", "depend", "model"] as const;
const START: Facts = {
  steps: "start",
  research: "start",
  depend: "start",
  model: "start",
};
const LETTERS = ["one_call", "workflow", "agent_inside", "agent"];

const asset = WidgetAssetSchema.parse(
  parseYaml(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        "content/courses/ccdv-f/assets/ccdvf-agent-design/ccdvf_workflow_path_lab.yaml",
      ),
      "utf8",
    ),
  ),
);
if (
  asset.widget_kind !== "what_if_lab" ||
  asset.lab.form !== "change_a_fact"
) {
  throw new Error("ccdvf_workflow_path_lab is not a change_a_fact lab");
}
const lab: ChangeAFactLab = asset.lab;
const newPlayer = () => createLabPlayer(asset) as unknown as Player;

/** The rule of the Step, in the order of the ticket. The model never decides. */
function expectedBest(facts: Facts): string {
  if (facts.steps === "other") return "agent";
  if (facts.research === "other") return "agent_inside";
  if (facts.depend === "other") return "workflow";
  return "one_call";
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
  player.act({ type: "click_sentence", sentenceId: "steps" });
  player.act({ type: "next" });
  for (const factId of ["depend", "research"]) {
    player.act({ type: "switch_fact", factId, to: "other" });
    player.act({ type: "next" });
  }
  player.act({ type: "pick_answer", answerId: "agent_inside" });
  player.act({ type: "next" });
  player.act({ type: "switch_fact", factId: "steps", to: "other" });
  return player;
}

describe("ccdvf_workflow_path_lab: 2 × 2 × 2 × 2 = 16 combinations", () => {
  it("gives the best answer of the rule in every combination, and a reason that fits it", () => {
    const seen = new Map<string, number>();
    for (const facts of allCombinations) {
      const label = JSON.stringify(facts);
      const row = findBestAnswer(lab, facts);
      expect(row.best, label).toBe(expectedBest(facts));
      seen.set(row.best, (seen.get(row.best) ?? 0) + 1);

      // Only the switched model may be called stronger, and no reason depends on it
      if (/stronger model/.test(row.why)) expect(facts.model, label).toBe("other");
      expect(findBestAnswer(lab, flip(facts, "model")).best, label).toBe(
        row.best,
      );
    }
    expect(Object.fromEntries(seen)).toEqual({
      one_call: 2,
      workflow: 2,
      agent_inside: 4,
      agent: 8,
    });
  });

  it("opens on one call, with nothing found and the goal not reached", () => {
    const player = newPlayer();
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe("find");
    expect(player.screen.facts).toBeNull();
    expect(player.screen.bestAnswerId).toBe("one_call");
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(LETTERS);
    const dryRun = changeAFactForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
  });

  it("accepts exactly the three sentences that decide at the start", () => {
    for (const sentence of lab.sentences) {
      const player = newPlayer();
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      const id = sentence.id as (typeof FACTS)[number];
      const decides =
        FACTS.includes(id) && expectedBest(flip(START, id)) !== "one_call";
      expect(player.screen.solved, sentence.id).toBe(decides);
      expect(player.screen.reply?.tone, sentence.id).toBe(
        decides ? "right" : "wrong",
      );
    }
  });

  it("has one solution in each round, and every reply names the answer that is best then", () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        expect(round.switches).toBe("model");
        const before = expectedBest(facts);
        facts = flip(facts, "model");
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
    expect(targets).toEqual(["workflow", "agent_inside", "trick", "agent"]);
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
