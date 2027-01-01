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

/** Ticket #267: every combination and every round of the lab in `ccarp-pay-for-what-helps` (2^3). */

type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type Facts = Record<(typeof FACTS)[number], FactState>;

const FACTS = ["budget", "wait", "goal"] as const;
const START: Facts = { budget: "start", wait: "start", goal: "start" };
const LETTERS = ["one_call", "fixed_calls", "agent_team", "night_batch"];

/** The numbers that the four answers show. */
const DESIGNS = [
  { id: "one_call", cost: 300, slowestSeconds: 6, wrong: 2_000 },
  { id: "fixed_calls", cost: 900, slowestSeconds: 14, wrong: 1_000 },
  { id: "agent_team", cost: 6_000, slowestSeconds: 90, wrong: 200 },
  { id: "night_batch", cost: 500, slowestSeconds: 24 * 3_600, wrong: 800 },
];
const COST_OF_ONE_FIX = 5;
const MINUTES_OF_ONE_FIX = 10;

const asset = WidgetAssetSchema.parse(
  parseYaml(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        "content/courses/ccar-p/assets/ccarp-whole-design/ccarp_pays_design_lab.yaml",
      ),
      "utf8",
    ),
  ),
);
if (
  asset.widget_kind !== "what_if_lab" ||
  asset.lab.form !== "change_a_fact"
) {
  throw new Error("ccarp_pays_design_lab is not a change_a_fact lab");
}
const lab: ChangeAFactLab = asset.lab;
const newPlayer = () => createLabPlayer(asset) as unknown as Player;

const total = (design: (typeof DESIGNS)[number]) =>
  design.cost + design.wrong * COST_OF_ONE_FIX;

/** The rule of the Step, worked out from the numbers: ceilings first, then the named goal. */
function expectedBest(facts: Facts): string {
  const budget = facts.budget === "start" ? 1_000 : 7_000;
  const longestWait = facts.wait === "start" ? 20 : 2 * 24 * 3_600;
  const allowed = DESIGNS.filter(
    (design) => design.cost <= budget && design.slowestSeconds <= longestWait,
  );
  const score = (design: (typeof DESIGNS)[number]) =>
    facts.goal === "start" ? design.wrong : total(design);
  return [...allowed].sort((a, b) => score(a) - score(b))[0].id;
}

const flip = (facts: Facts, id: (typeof FACTS)[number]): Facts => ({
  ...facts,
  [id]: facts[id] === "start" ? "other" : "start",
});

const allCombinations = Array.from({ length: 8 }, (_, bits) =>
  Object.fromEntries(
    FACTS.map((id, i) => [id, bits & (1 << i) ? "other" : "start"]),
  ),
) as Facts[];

/** Plays the first task and all three rounds, up to the free play. */
function playToTheEnd(lastFact: "budget" | "goal"): Player {
  const player = newPlayer();
  player.act({ type: "click_sentence", sentenceId: "wait" });
  player.act({ type: "next" });
  player.act({ type: "pick_answer", answerId: "fixed_calls" });
  player.act({ type: "next" });
  player.act({ type: "switch_fact", factId: "wait", to: "other" });
  player.act({ type: "next" });
  player.act({
    type: "switch_fact",
    factId: lastFact,
    to: lastFact === "budget" ? "start" : "other",
  });
  return player;
}

describe("ccarp_pays_design_lab: 2 × 2 × 2 = 8 combinations", () => {
  it("shows the numbers that this test calculates with", () => {
    for (const design of DESIGNS) {
      const answer = lab.answers.find((entry) => entry.id === design.id)!;
      expect(answer.text).toContain(`$${design.cost.toLocaleString("en-US")} a month`);
      expect(answer.text).toContain(
        `${design.wrong.toLocaleString("en-US")} wrong sorts`,
      );
      expect(answer.text).toContain(
        design.id === "night_batch"
          ? "up to 24 hours"
          : `at worst ${design.slowestSeconds} seconds`,
      );
    }
    const fixing = lab.sentences.find((sentence) => sentence.id === "fixing")!;
    expect(fixing.text).toContain(`${MINUTES_OF_ONE_FIX} minutes`);
    expect(fixing.text).toContain(`$${COST_OF_ONE_FIX}`);
  });

  it("gives the best answer of the rule in every combination", () => {
    const seen = new Map<string, number>();
    for (const facts of allCombinations) {
      const row = findBestAnswer(lab, facts);
      expect(row.best, JSON.stringify(facts)).toBe(expectedBest(facts));
      seen.set(row.best, (seen.get(row.best) ?? 0) + 1);
    }
    expect(Object.fromEntries(seen)).toEqual({
      fixed_calls: 4,
      agent_team: 1,
      night_batch: 3,
    });
  });

  it("states only true totals and savings in the reasons", () => {
    const [one, fixed, team, batch] = DESIGNS;
    const dollars = (amount: number) => `$${amount.toLocaleString("en-US")}`;
    const hours = (wrong: number) => Math.round((wrong * MINUTES_OF_ONE_FIX) / 60);
    const why = (facts: Facts) => findBestAnswer(lab, facts).why;

    for (const facts of allCombinations.filter((entry) => entry.goal === "other")) {
      const text = why(facts);
      expect(text).toContain(dollars(total(one)));
      expect(text).toContain(dollars(total(fixed)));
      if (facts.wait === "other") expect(text).toContain(dollars(total(batch)));
      if (facts.wait === "other" && facts.budget === "other") {
        expect(text).toContain(dollars(total(team)));
      }
    }
    expect(why(START)).toContain(dollars(fixed.cost - one.cost));
    expect(why(START)).toContain(`${hours(one.wrong - fixed.wrong)} hours`);
    const teamWins = why({ budget: "other", wait: "other", goal: "start" });
    expect(teamWins).toContain(dollars(team.cost - batch.cost));
    expect(teamWins).toContain(`${hours(batch.wrong - team.wrong)} hours`);
  });

  it("opens on the fixed calls, with nothing found and the goal not reached", () => {
    const player = newPlayer();
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe("find");
    expect(player.screen.facts).toBeNull();
    expect(player.screen.bestAnswerId).toBe("fixed_calls");
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(LETTERS);
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it("accepts only the waiting customer as the sentence that decides", () => {
    for (const sentence of lab.sentences) {
      const player = newPlayer();
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      const id = sentence.id as (typeof FACTS)[number];
      const decides =
        FACTS.includes(id) && expectedBest(flip(START, id)) !== "fixed_calls";
      expect(decides, sentence.id).toBe(sentence.id === "wait");
      expect(player.screen.solved, sentence.id).toBe(decides);
      expect(player.screen.reply?.tone, sentence.id).toBe(
        decides ? "right" : "wrong",
      );
    }
  });

  it("names the answer that is best then in every reply, and only the last round has two solutions", () => {
    let facts = START;
    const solved: string[][] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        expect(round.switches).toBe("budget");
        const before = expectedBest(facts);
        facts = flip(facts, "budget");
        expect(expectedBest(facts)).toBe(before);
        expect(round.reply).toContain(`${letterOf(before)} stays the best answer`);
        continue;
      }
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      for (const id of FACTS) {
        const said = /\b([A-D]) (?:is|becomes|stays) the best answer/.exec(
          round.replies[id],
        );
        expect(said?.[1], `${round.target}/${id}`).toBe(
          letterOf(expectedBest(flip(facts, id))),
        );
      }
      const solutions = FACTS.filter(
        (id) => expectedBest(flip(facts, id)) === round.target,
      );
      solved.push(solutions);
      facts = flip(facts, solutions[0]);
    }
    expect(solved).toEqual([["wait"], ["budget", "goal"]]);
  });

  it.each(["budget", "goal"] as const)(
    "reaches the free play through the %s, where the player shows the same 8 answers",
    (lastFact) => {
      const player = playToTheEnd(lastFact);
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
    },
  );
});

function letterOf(answerId: string): string {
  return "ABCD"[LETTERS.indexOf(answerId)];
}
