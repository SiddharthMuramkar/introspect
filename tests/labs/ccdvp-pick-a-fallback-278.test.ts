import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { createLabPlayer } from "@/lib/content/qa/rpc-dry-run";
import { WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import { findBestAnswer } from "@/lib/labs/what-if-lab/change-a-fact/evaluate";
import { changeAFactForm } from "@/lib/labs/what-if-lab/change-a-fact/server";
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from "@/lib/labs/what-if-lab/change-a-fact/types";
import { guessAndRunForm } from "@/lib/labs/what-if-lab/guess-and-run/server";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";

/** Ticket #278: every combination of both labs in `ccdvp-pick-a-fallback` (16 and 12). */

function readAsset(name: string) {
  return WidgetAssetSchema.parse(
    parseYaml(
      fs.readFileSync(
        path.resolve(
          process.cwd(),
          "content/courses/ccdv-p/assets/ccdvp-reliability",
          `${name}.yaml`,
        ),
        "utf8",
      ),
    ),
  );
}

const shareAsset = readAsset("ccdvp_fallback_what_they_share");
if (
  shareAsset.widget_kind !== "what_if_lab" ||
  shareAsset.lab.form !== "change_a_fact"
) {
  throw new Error("ccdvp_fallback_what_they_share is not a change_a_fact lab");
}
const shareLab = shareAsset.lab;

const gatewayAsset = readAsset("ccdvp_fallback_gateway_drops");
if (
  gatewayAsset.widget_kind !== "what_if_lab" ||
  gatewayAsset.lab.form !== "guess_and_run"
) {
  throw new Error("ccdvp_fallback_gateway_drops is not a guess_and_run lab");
}
const gatewayLab = gatewayAsset.lab;

const FACTS = ["failed", "data", "contract", "customers"] as const;
type FactId = (typeof FACTS)[number];
type Facts = Record<FactId, FactState>;
type SharePlayer = LabPlayer<
  ChangeAFactScreen,
  ChangeAFactDraft,
  ChangeAFactAction
>;

const START: Facts = {
  failed: "start",
  data: "start",
  contract: "start",
  customers: "start",
};
const ANSWERS = ["another_model", "any_region", "second_platform", "give_less"];
const letterOf = (answerId: string) => "ABCD"[ANSWERS.indexOf(answerId)];
const newSharePlayer = () =>
  createLabPlayer(shareAsset) as unknown as SharePlayer;

/** The order of the ticket: the smallest change that works and is allowed. */
function expectedBest(facts: Facts): string {
  if (facts.failed === "start") return "another_model";
  if (facts.data === "other") return "any_region";
  if (facts.contract === "other") return "second_platform";
  return "give_less";
}

const flip = (facts: Facts, id: FactId): Facts => ({
  ...facts,
  [id]: facts[id] === "start" ? "other" : "start",
});

const allFacts = Array.from({ length: 16 }, (_, bits) =>
  Object.fromEntries(
    FACTS.map((id, i) => [id, bits & (1 << i) ? "other" : "start"]),
  ),
) as Facts[];

describe("ccdvp_fallback_what_they_share: 2 × 2 × 2 × 2 = 16 combinations", () => {
  it("gives the best answer of the rule in every combination", () => {
    const seen = new Map<string, number>();
    for (const facts of allFacts) {
      const label = JSON.stringify(facts);
      const row = findBestAnswer(shareLab, facts);
      expect(row.best, label).toBe(expectedBest(facts));
      expect(row.why.length, label).toBeGreaterThan(40);
      // The number of customers never decides
      expect(
        findBestAnswer(shareLab, flip(facts, "customers")).best,
        label,
      ).toBe(row.best);
      seen.set(row.best, (seen.get(row.best) ?? 0) + 1);
    }
    expect(Object.fromEntries(seen)).toEqual({
      another_model: 8,
      any_region: 4,
      second_platform: 2,
      give_less: 2,
    });
  });

  it("opens on another model, and exactly one sentence decides", () => {
    const player = newSharePlayer();
    expect(player.screen.bestAnswerId).toBe("another_model");
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(ANSWERS);
    for (const sentence of shareLab.sentences) {
      const attempt = newSharePlayer();
      attempt.act({ type: "click_sentence", sentenceId: sentence.id });
      const id = sentence.id as FactId;
      const decides =
        FACTS.includes(id) && expectedBest(flip(START, id)) !== "another_model";
      expect(decides, sentence.id).toBe(sentence.id === "failed");
      expect(attempt.screen.solved, sentence.id).toBe(decides);
    }
    expect(changeAFactForm.dryRun(shareLab, newSharePlayer).problems).toEqual(
      [],
    );
  });

  it("has one solution in each round, and every reply names the answer that is best then", () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of shareLab.rounds) {
      if (round.type === "trick") {
        expect(round.switches).toBe("customers");
        const before = expectedBest(facts);
        facts = flip(facts, "customers");
        expect(expectedBest(facts)).toBe(before);
        expect(round.reply).toContain(
          `${letterOf(before)} stays the best answer`,
        );
        targets.push("trick");
        continue;
      }
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      const solutions = FACTS.filter(
        (id) => expectedBest(flip(facts, id)) === round.target,
      );
      expect(solutions, round.target).toHaveLength(1);
      for (const id of FACTS) {
        const now = expectedBest(flip(facts, id));
        const reply = round.replies[id];
        const label = `${round.target} / ${id}`;
        if (now === round.target) {
          expect(reply, label).toMatch(
            new RegExp(`\\b${letterOf(now)} is the best answer`),
          );
        } else if (now === expectedBest(facts)) {
          expect(reply, label).toMatch(
            new RegExp(
              `\\b${letterOf(now)} (is the smaller change and )?stays the best answer`,
            ),
          );
        } else {
          expect(reply, label).toContain(
            `${letterOf(now)} becomes the best answer, not ${letterOf(round.target)}`,
          );
        }
      }
      facts = flip(facts, solutions[0]!);
      targets.push(round.target);
    }
    expect(targets).toEqual([
      "give_less",
      "trick",
      "second_platform",
      "any_region",
    ]);
  });
});

type GatewayPlayer = LabPlayer<
  GuessAndRunScreen,
  GuessAndRunDraft,
  GuessAndRunAction
>;
const newGatewayPlayer = () =>
  createLabPlayer(gatewayAsset) as unknown as GatewayPlayer;

const BETWEEN = ["nothing", "known_fields", "all_fields"] as const;
const MODEL_IDS = ["same_id", "bedrock_id"] as const;
const TOOLS = ["connector", "own_code"] as const;
const ROWS = ["caching", "model_name", "mcp_tools", "one_place"] as const;

const allSetups = BETWEEN.flatMap((between) =>
  MODEL_IDS.flatMap((model_id) =>
    TOOLS.map((tools) => ({ between, model_id, tools })),
  ),
);

describe("ccdvp_fallback_gateway_drops: 3 × 2 × 2 = 12 combinations", () => {
  it("gives the right rows, count, guess and goal in every combination", () => {
    expect(allSetups).toHaveLength(12);
    const winners: unknown[] = [];
    const reasons = new Set<string>();
    for (const settings of allSetups) {
      const label = JSON.stringify(settings);
      const expected = {
        caching: settings.between !== "known_fields",
        model_name: settings.model_id === "bedrock_id",
        mcp_tools: settings.tools === "own_code",
        one_place: settings.between !== "nothing",
      };
      const right = Object.values(expected).filter(Boolean).length;
      const player = newGatewayPlayer();
      const guess =
        right === 4 ? "guess_four" : right >= 2 ? "guess_middle" : "guess_few";
      player.act({ type: "run" }, { settings, guess });
      const run = player.screen.run!;
      for (const id of ROWS) {
        expect(run.rows[id]!.right, `${label} / ${id}`).toBe(expected[id]);
        expect(run.rows[id]!.text.length, `${label} / ${id}`).toBeGreaterThan(
          15,
        );
      }
      const line =
        right === 4
          ? "All 4 parts work."
          : `${right} of 4 parts ${right === 1 ? "works" : "work"}.`;
      expect(run.line, label).toBe(line);
      expect(run.goalReached, label).toBe(right === 4);
      expect(player.completed, label).toBe(right === 4);
      expect(run.why.length, label).toBeGreaterThan(40);
      reasons.add(run.why);
      // A stopped cache is named as such, and nowhere else
      expect(/`usage`|no error tells you/.test(run.why), label).toBe(
        !expected.caching,
      );
      if (right === 4) winners.push(settings);
    }
    expect(winners).toEqual([
      { between: "all_fields", model_id: "bedrock_id", tools: "own_code" },
    ]);
    expect(reasons.size).toBe(12);
  });

  it("opens with three faults, and no single change makes all parts work", () => {
    const player = newGatewayPlayer();
    const opening = {
      between: "known_fields",
      model_id: "same_id",
      tools: "connector",
    };
    expect(player.screen.run).toBeNull();
    expect(player.draft.settings).toEqual(opening);
    player.act({ type: "run" }, { guess: "guess_middle" });
    expect(ROWS.map((id) => player.screen.run!.rows[id]!.right)).toEqual([
      false,
      false,
      false,
      true,
    ]);

    const oneChange = [
      { ...opening, between: "nothing" },
      { ...opening, between: "all_fields" },
      { ...opening, model_id: "bedrock_id" },
      { ...opening, tools: "own_code" },
    ];
    for (const settings of oneChange) {
      player.act({ type: "run" }, { settings, guess: "guess_middle" });
      expect(player.screen.run!.goalReached, JSON.stringify(settings)).toBe(
        false,
      );
    }
    expect(player.completed).toBe(false);
    expect(
      guessAndRunForm.dryRun(gatewayLab, newGatewayPlayer).problems,
    ).toEqual([]);
  });
});
