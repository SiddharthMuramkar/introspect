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

/** Ticket #262: every combination of the search lab, and the costs that the walkthrough names. */

type SearchPlayer = LabPlayer<
  GuessAndRunScreen,
  GuessAndRunDraft,
  GuessAndRunAction
>;

function readAsset(assetId: string) {
  const file = path.resolve(
    process.cwd(),
    "content/courses/ccar-p/assets/ccarp-search-and-uptime",
    `${assetId}.yaml`,
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, "utf8")));
}

const BOTH = [true, false] as const;
const FALLBACKS = ["answer_anyway", "not_found", "search_again"] as const;
const MISS_ROWS = [
  "fig_water",
  "filter_code",
  "dead_hedge",
  "prize_rose",
] as const;
const LIMIT_ROWS = ["cost_limit", "wait_limit"] as const;

describe("ccarp_search_repair_lab: 2 × 2 × 2 × 3 = 24 combinations", () => {
  const asset = readAsset("ccarp_search_repair_lab");
  if (asset.widget_kind !== "what_if_lab") throw new Error("not a What-if Lab");
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as SearchPlayer;

  it("opens with a plain search that answers anyway: all four questions fail and both limits hold", () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      search_parts: { notes: false, exact_words: false, rerank: false },
      when_unsure: "answer_anyway",
    });
    expect(player.screen.run).toBeNull();
    player.act(
      { type: "run" },
      { settings: player.draft.settings, guess: "nobody" },
    );
    const { rows } = player.screen.run!;
    expect(MISS_ROWS.filter((id) => rows[id].right)).toEqual([]);
    expect(LIMIT_ROWS.filter((id) => rows[id].right)).toEqual([...LIMIT_ROWS]);
    expect(MISS_ROWS.filter((id) => rows[id].text.includes("made-up"))).toEqual(
      ["prize_rose"],
    );
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it("keeps six one-line rows, so that the tallest state stays low", () => {
    expect(lab.rows).toHaveLength(6);
    for (const row of lab.rows) {
      expect(row.detail, row.id).toBeUndefined();
      for (const { text } of row.outcomes) {
        expect(
          row.title.length + text.length,
          `${row.title} ${text}`,
        ).toBeLessThanOrEqual(90);
      }
    }
  });

  it("repairs each miss at its own place, counts the extra rounds and has exactly one winner", () => {
    const goals: unknown[] = [];
    let count = 0;
    for (const notes of BOTH) {
      for (const exact_words of BOTH) {
        for (const rerank of BOTH) {
          for (const when_unsure of FALLBACKS) {
            count += 1;
            const settings = {
              search_parts: { notes, exact_words, rerank },
              when_unsure,
            };
            const label = JSON.stringify(settings);
            const player = newPlayer();
            player.act({ type: "run" }, { settings, guess: "one_or_two" });
            const run = player.screen.run!;
            expect(run, label).toEqual(
              evaluateRun(lab, {
                settings,
                guess: "one_or_two",
                previous: null,
              }),
            );
            const { rows } = run;

            // One repair for each place. Only a second search can follow up on the rose's name.
            expect(rows.fig_water.right, label).toBe(notes);
            expect(rows.filter_code.right, label).toBe(exact_words);
            expect(rows.dead_hedge.right, label).toBe(rerank);
            expect(rows.prize_rose.right, label).toBe(
              when_unsure === "search_again",
            );

            // A miss reads as its fallback says: a wrong answer, no answer, or two searches.
            for (const id of MISS_ROWS) {
              if (rows[id].right) continue;
              const start = {
                answer_anyway: /^Gets /,
                not_found: /^No answer: /,
                search_again: /^Two searches, no answer: /,
              }[when_unsure];
              expect(rows[id].text, label).toMatch(start);
            }

            // Each question whose first search finds too little takes an extra round.
            const firstSearchMisses =
              4 - [notes, exact_words, rerank].filter(Boolean).length;
            const extraRounds =
              when_unsure === "search_again" ? firstSearchMisses : 0;
            expect(rows.cost_limit.right, label).toBe(extraRounds <= 1);
            const rounds = extraRounds === 0 ? "No" : String(extraRounds);
            expect(
              rows.cost_limit.text.startsWith(`${rounds} extra round`),
              label,
            ).toBe(true);
            // The notes are paid once, at indexing. The reranker is paid with each question.
            const price = {
              none: "",
              notes: " The notes cost money once.",
              rerank: " Reranking costs a little each time.",
              both: " Notes cost once, reranking each time.",
            }[notes ? (rerank ? "both" : "notes") : rerank ? "rerank" : "none"];
            expect(
              rows.cost_limit.text.replace(
                /^.*?rounds?(, one for each question)?\./,
                "",
              ),
              label,
            ).toBe(price);

            // Example times: 2 s for a round, 0.2 s for the reranker, shared by four questions.
            const wait = 2 + (rerank ? 0.2 : 0) + (2 * extraRounds) / 4;
            expect(rows.wait_limit.text, label).toBe(
              `${wait.toFixed(1)} seconds.`,
            );
            expect(rows.wait_limit.right, label).toBe(
              Number(wait.toFixed(1)) <= 3,
            );

            const right = MISS_ROWS.filter((id) => rows[id].right).length;
            const broken = LIMIT_ROWS.filter((id) => !rows[id].right).length;
            expect(run.line, label).toMatch(
              new RegExp(
                `^${right} of 4 answers ${right === 1 ? "is" : "are"} right`,
              ),
            );
            expect(run.line.includes("both limits are broken"), label).toBe(
              broken === 2,
            );
            expect(run.line.includes("one limit is broken"), label).toBe(
              broken === 1,
            );

            const everyRow = right === 4 && broken === 0;
            expect(run.goalReached, label).toBe(everyRow);
            expect(player.completed, label).toBe(everyRow);
            if (run.goalReached) goals.push(settings);
          }
        }
      }
    }
    expect(count).toBe(24);
    expect(goals).toEqual([
      {
        search_parts: { notes: true, exact_words: true, rerank: true },
        when_unsure: "search_again",
      },
    ]);
  });

  it("explains the first place where a chunk got lost, from the index to the ranking", () => {
    for (const notes of BOTH) {
      for (const exact_words of BOTH) {
        for (const rerank of BOTH) {
          for (const when_unsure of ["answer_anyway", "not_found"] as const) {
            const settings = {
              search_parts: { notes, exact_words, rerank },
              when_unsure,
            };
            const { why } = evaluateRun(lab, {
              settings,
              guess: "nobody",
              previous: null,
            })!;
            const sign = !notes
              ? "names no plant"
              : !exact_words
                ? "HX-204"
                : !rerank
                  ? "place 30"
                  : "two lookups";
            expect(why, JSON.stringify(settings)).toContain(sign);
          }
        }
      }
    }
  });
});

describe("ccarp_search_rank_or_load: the costs for 1,000 questions", () => {
  // Claude Sonnet 5.6 on 1 January 2027, in dollars for one token.
  const PRICE = {
    input: 2e-6,
    cacheWrite: 2.5e-6,
    cacheRead: 0.1e-6,
    output: 10e-6,
  };
  // `tools` is the system prompt that the API adds to a request with tools (pricing page).
  const SIZE = {
    system: 400,
    tools: 285,
    listLine: 50,
    guide: 3_000,
    question: 100,
    call: 60,
    answer: 200,
  };
  const QUESTIONS = 1_000;

  function costUpFront(cacheIsWarm: boolean, guides = 12): number {
    const prefix = SIZE.system + guides * SIZE.guide;
    const perQuestion =
      SIZE.question * PRICE.input + SIZE.answer * PRICE.output;
    return cacheIsWarm
      ? prefix * PRICE.cacheWrite +
          (QUESTIONS - 1) * prefix * PRICE.cacheRead +
          QUESTIONS * perQuestion
      : QUESTIONS * (prefix * PRICE.input + perQuestion);
  }

  function costListFirst(
    shareWithGuide: number,
    cacheIsWarm: boolean,
    guides = 12,
  ): number {
    const prefix = SIZE.system + SIZE.tools + guides * SIZE.listLine;
    const prefixPrice = prefix * (cacheIsWarm ? PRICE.cacheRead : PRICE.input);
    const withoutGuide =
      prefixPrice + SIZE.question * PRICE.input + SIZE.answer * PRICE.output;
    // The second request sends the first one again, with the tool call and the opened guide.
    const withGuide =
      withoutGuide +
      SIZE.call * PRICE.output +
      prefixPrice +
      (SIZE.question + SIZE.call + SIZE.guide) * PRICE.input;
    return (
      (cacheIsWarm ? prefix * PRICE.cacheWrite : 0) +
      QUESTIONS *
        ((1 - shareWithGuide) * withoutGuide + shareWithGuide * withGuide)
    );
  }

  const asset = readAsset("ccarp_search_rank_or_load");
  if (asset.widget_kind !== "scenario_walkthrough")
    throw new Error("not a walkthrough");
  const choice = (stageId: string, choiceId: string) => {
    const found = asset.stages
      .find((stage) => stage.stage_id === stageId)
      ?.choices.find((entry) => entry.choice_id === choiceId);
    if (!found) throw new Error(`${stageId}/${choiceId} is missing`);
    return `${found.consequence_markdown} ${found.tradeoff_note ?? ""}`.replace(
      /\s+/g,
      " ",
    );
  };
  /** To the next ten cents, as the walkthrough says it. */
  const dollars = (amount: number) =>
    `$${(Math.round(amount * 10) / 10).toFixed(2)}`;

  it("names the computed cost of each way with a warm cache", () => {
    const upFront = dollars(costUpFront(true));
    const fewNeedIt = dollars(costListFirst(0.2, true));
    const mostNeedIt = dollars(costListFirst(0.8, true));
    expect([upFront, fewNeedIt, mostNeedIt]).toEqual([
      "$5.90",
      "$3.70",
      "$8.00",
    ]);

    for (const choiceId of ["all_guides", "list_first"]) {
      expect(choice("stage_few_need_it", choiceId)).toContain(upFront);
      expect(choice("stage_few_need_it", choiceId)).toContain(fewNeedIt);
    }
    for (const choiceId of ["keep_list", "all_guides_cached"]) {
      expect(choice("stage_most_need_it", choiceId)).toContain(upFront);
      expect(choice("stage_most_need_it", choiceId)).toContain(mostNeedIt);
    }
  });

  it("names the computed cost of each way when the cache is empty each time", () => {
    const upFront = `$${Math.round(costUpFront(false))}`;
    const listFirst = `$${Math.round(costListFirst(0.8, false))}`;
    expect([upFront, listFirst]).toEqual(["$75", "$12"]);
    const note = choice("stage_most_need_it", "all_guides_cached");
    expect(note).toContain(upFront);
    expect(note).toContain(listFirst);
  });

  it("says correctly when one guide at the full price costs more than the whole set from the cache", () => {
    const oneGuide = SIZE.guide * PRICE.input;
    // 12 guides in the walkthrough, 15 in Quiz 1. With 40, the list wins, as the walkthrough says.
    expect(12 * SIZE.guide * PRICE.cacheRead).toBeLessThan(oneGuide);
    expect(15 * SIZE.guide * PRICE.cacheRead).toBeLessThan(oneGuide);
    expect(40 * SIZE.guide * PRICE.cacheRead).toBeGreaterThan(oneGuide);
    expect(costUpFront(true, 15)).toBeLessThan(costListFirst(0.9, true, 15));
    expect(costUpFront(true, 40)).toBeGreaterThan(costListFirst(0.8, true, 40));
  });

  it("marks exactly one option of each decision as low risk", () => {
    expect(asset.stages).toHaveLength(4);
    for (const stage of asset.stages) {
      const low = stage.choices.filter((entry) => entry.risk_level === "low");
      expect(low, stage.stage_id).toHaveLength(1);
    }
  });
});
