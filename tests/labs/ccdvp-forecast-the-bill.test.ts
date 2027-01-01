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
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";
import type { LabAsset } from "./lab-samples";

/**
 * Ticket #287: every combination of the two labs of `ccdvp-forecast-the-bill`, every sum of its
 * three decisions and the facts that the recall twins turn around.
 *   - Step 2 (`ccdvp_forecast_s2_bill_lab`): 2 x 2 x 2 x 2 = 16
 *   - Step 3 (`ccdvp_forecast_s3_cascade_lab`): 2 x 2 x 2 = 8
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Walkthrough = Extract<
  WidgetAssetDocument,
  { widget_kind: "scenario_walkthrough" }
>;
type Check = Extract<WidgetAssetDocument, { widget_kind: "concept_check" }>;

const BILL_LAB = "ccdvp_forecast_s2_bill_lab";
const CASCADE_LAB = "ccdvp_forecast_s3_cascade_lab";

function read(assetId: string): WidgetAssetDocument {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-p/assets/ccdvp-cost-and-speed/${assetId}.yaml`,
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, "utf8")));
}

const open = (assetId: string) =>
  createLabPlayer(read(assetId) as LabAsset) as unknown as Player;

function run(assetId: string, settings: Record<string, string>, guess: string) {
  const player = open(assetId);
  player.act({ type: "run" }, { settings, guess });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

// List prices of Claude Sonnet 5.6 per million tokens, read on the pricing page on 2027-01-01.
const PRICE = { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 };
const M = 1_000_000;
const whole = (dollars: number) =>
  `$${Math.round(dollars + 1e-9).toLocaleString("en-US")}`;
const cents = (dollars: number) => `$${dollars.toFixed(2)}`;

describe("Work out next month's bill: QA dry runs", () => {
  it.each([BILL_LAB, CASCADE_LAB])("%s passes the dry run", (assetId) => {
    const report = runWidgetAssetQaDryRun(read(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe("Step 1: the biggest line of four apps", () => {
  it("is the shop chat, and not the most tasks or the most expensive task", () => {
    const check = read("ccdvp_forecast_s1_biggest_line") as Check;
    const rows = check
      .code_snippet!.trim()
      .split("\n")
      .slice(2)
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .map(([, app, tasks, cost]) => ({
        app,
        tasks: Number(tasks.replace(/,/g, "")),
        cost: Number(cost.replace("$", "")),
      }));
    const top = (value: (row: (typeof rows)[number]) => number) =>
      [...rows].sort((a, b) => value(b) - value(a))[0].app;
    expect(top((row) => row.tasks)).toBe("Review filter");
    expect(top((row) => row.cost)).toBe("Supplier reports");
    expect(top((row) => row.tasks * row.cost)).toBe("Shop chat");

    const summary = check.server_only!.explanation_summary!;
    for (const row of rows)
      expect(summary, row.app).toContain(whole(row.tasks * row.cost));

    // The change that is right saves more than the best that the other safe changes can do.
    const chat = (30_000 * PRICE.input + 1_000 * PRICE.output) / M;
    expect(chat).toBeCloseTo(0.07);
    const cached = (27_000 * (PRICE.input - PRICE.read) * 200_000) / M;
    expect(Math.round(cached / 1_000)).toBe(10);
    expect(cached).toBeGreaterThan(4_500 / 2 + 3_000 / 2);
  });
});

describe("Step 2: forecast next month (16 combinations)", () => {
  const VOLUME = { this_month: 200_000, planned: 300_000 };
  const SHARE = { steady: 0.9, drop: 0.6 };
  const TRIES = { left_out: 1, included: 1.1 };
  const COUNT = { old_count: 1, new_count: 1.15 };
  type Settings = {
    volume: keyof typeof VOLUME;
    cache_share: keyof typeof SHARE;
    second_tries: keyof typeof TRIES;
    token_count: keyof typeof COUNT;
  };
  const REAL: Settings = {
    volume: "planned",
    cache_share: "drop",
    second_tries: "included",
    token_count: "new_count",
  };
  const ROW_OF = {
    volume: "questions_row",
    cache_share: "cache_row",
    second_tries: "tries_row",
    token_count: "tokens_row",
  } as const;
  const KEYS = Object.keys(ROW_OF) as Array<keyof Settings>;

  // Of the input that isn't read from the cache, 80% is written and 20% is normal input.
  const REST = 0.8 * PRICE.write5m + 0.2 * PRICE.input;
  function question(s: Settings): number {
    const share = SHARE[s.cache_share];
    const input = 30_000 * COUNT[s.token_count];
    return (
      (input * (share * PRICE.read + (1 - share) * REST) +
        1_000 * PRICE.output) /
      M
    );
  }
  const bill = (s: Settings) =>
    VOLUME[s.volume] * question(s) * TRIES[s.second_tries];
  /** The sum as the learner reads it: tasks, second tries and the cost of one question. */
  const shownSum = (s: Settings) =>
    [
      VOLUME[s.volume].toLocaleString("en-US"),
      ...(s.second_tries === "included" ? ["1.1"] : []),
      `$${Number(question(s).toFixed(6))}`,
    ].join(" × ");

  const all: Settings[] = [];
  for (const volume of Object.keys(VOLUME) as Array<Settings["volume"]>)
    for (const cache_share of Object.keys(SHARE) as Array<
      Settings["cache_share"]
    >)
      for (const second_tries of Object.keys(TRIES) as Array<
        Settings["second_tries"]
      >)
        for (const token_count of Object.keys(COUNT) as Array<
          Settings["token_count"]
        >)
          all.push({ volume, cache_share, second_tries, token_count });

  it("uses the sums of the ticket", () => {
    expect(REST).toBeCloseTo(2.4);
    const base: Settings = {
      volume: "this_month",
      cache_share: "steady",
      second_tries: "left_out",
      token_count: "old_count",
    };
    expect(open(BILL_LAB).draft.settings).toEqual(base);
    const growth = { ...base, volume: "planned" } as Settings;
    const cacheDrop = { ...growth, cache_share: "drop" } as Settings;
    const tries = { ...cacheDrop, second_tries: "included" } as Settings;
    expect([base, growth, cacheDrop, tries, REAL].map(bill).map(whole)).toEqual(
      ["$3,980", "$5,970", "$12,180", "$13,398", "$14,913"],
    );
    // The fewer cache reads move the bill more than the growth.
    expect(bill(cacheDrop) - bill(growth)).toBeGreaterThan(
      bill(growth) - bill(base),
    );
  });

  it("shows the worked-out forecast and every gap for all 16", () => {
    const goals: Settings[] = [];
    for (const settings of all) {
      const key = Object.values(settings).join("|");
      const result = run(BILL_LAB, settings, "fewer_reads");
      expect(result.line, key).toBe(
        `Forecast: ${shownSum(settings)} = ${whole(bill(settings))}. Real bill: ${whole(bill(REAL))}.`,
      );
      const gaps = KEYS.filter((k) => settings[k] !== REAL[k]);
      for (const k of KEYS) {
        const row = result.rows[ROW_OF[k]];
        expect(row.right, `${key} ${k}`).toBe(!gaps.includes(k));
        const gap = bill({ ...settings, [k]: REAL[k] }) - bill(settings);
        if (gaps.includes(k))
          expect(row.text, `${key} ${k}`).toContain(
            `That alone adds ${whole(gap)}.`,
          );
        else expect(row.text, `${key} ${k}`).not.toContain("adds");
      }
      // The reason names the gap that is really the biggest one.
      const biggest = gaps
        .map((k) => ({ k, gap: bill({ ...settings, [k]: REAL[k] }) }))
        .sort((a, b) => b.gap - a.gap)[0]?.k;
      const opening =
        gaps.length === 1 ? "One gap is open: the" : "The biggest gap is the";
      if (biggest === "cache_share")
        expect(result.why, key).toContain(`${opening} cache`);
      if (biggest === "volume")
        expect(result.why, key).toContain(`${opening} 100,000`);
      expect(result.why.includes("make each other bigger"), key).toBe(
        gaps.length > 1,
      );
      if (result.goalReached) goals.push(settings);
    }
    expect(all).toHaveLength(16);
    expect(goals).toEqual([REAL]);
  });

  it("states the tokens of one question, so that each sum can be checked", () => {
    const { goal } = open(BILL_LAB).screen;
    expect(goal).toContain("30,000 input tokens");
    expect(goal).toContain(
      `1,000 output tokens for ${cents((1_000 * PRICE.output) / M)}`,
    );
  });

  it("asks for a good case, a bad case and the biggest saving next to the win", () => {
    const win = run(BILL_LAB, REAL, "fewer_reads");
    const good = bill({
      ...REAL,
      cache_share: "steady",
      second_tries: "left_out",
    });
    expect(win.note).toContain(whole(good));
    expect(win.note).toContain(whole(bill(REAL)));
    expect(win.why).toContain(whole(bill({ ...REAL, cache_share: "steady" })));
  });
});

describe("Step 3: small model first, or straight to the big one (8 combinations)", () => {
  const TICKETS = 1_000;
  const BIG = { price: 0.1, wrong: 0.03 };
  const SMALL = { half: 0.05, tenth: 0.01 };
  const FOUND = { fields_filled: 0.5, order_data: 1 };
  const FAILS = { easy: 0.2, hard: 0.95 };
  type Model = keyof typeof SMALL;
  type Finder = keyof typeof FOUND;

  function cascade(group: keyof typeof FAILS, model: Model, finder: Finder) {
    const wrong = TICKETS * FAILS[group];
    const found = wrong * FOUND[finder];
    return {
      found,
      cost: TICKETS * SMALL[model] + found * BIG.price,
      wrong: wrong - found + Math.round(found * BIG.wrong),
    };
  }
  const alone = { cost: TICKETS * BIG.price, wrong: TICKETS * BIG.wrong };

  it("opens with the cheapest setup, which reaches one goal", () => {
    expect(open(CASCADE_LAB).draft.settings).toEqual({
      small_model: "tenth",
      answer_check: "fields_filled",
      hard_route: "cascade",
    });
    // 475 that the check misses and 14 of the big model: 489, not 490.
    expect(cascade("hard", "tenth", "fields_filled").wrong).toBe(489);
  });

  it("shows the worked-out money, mistakes and goals for all 8", () => {
    const goals: string[] = [];
    let total = 0;
    for (const model of Object.keys(SMALL) as Model[])
      for (const finder of Object.keys(FOUND) as Finder[])
        for (const route of ["cascade", "big_model"] as const) {
          total += 1;
          const key = `${model}|${finder}|${route}`;
          const easy = cascade("easy", model, finder);
          const hard =
            route === "cascade" ? cascade("hard", model, finder) : alone;
          const result = run(
            CASCADE_LAB,
            { small_model: model, answer_check: finder, hard_route: route },
            "one_or_two",
          );
          const { easy_quality, easy_cost, hard_group } = result.rows;

          expect(easy_quality.right, key).toBe(easy.wrong <= 30);
          expect(easy_quality.text, key).toContain(
            finder === "order_data"
              ? `all but ${easy.wrong}.`
              : `${easy.wrong} wrong answers went out`,
          );
          expect(easy_cost.right, key).toBe(easy.cost <= 40);
          expect(easy_cost.text, key).toContain(`: ${whole(easy.cost)}.`);
          expect(easy_cost.text, key).toContain(
            `for ${easy.found} second tries`,
          );

          expect(hard_group.right, key).toBe(
            hard.wrong <= 30 && hard.cost <= 100,
          );
          const hardCost = Number.isInteger(hard.cost)
            ? whole(hard.cost)
            : cents(hard.cost);
          expect(hard_group.text, key).toContain(hardCost);
          if (hard.wrong > 30)
            expect(hard_group.text, key).toContain(
              `${hard.wrong} wrong answers`,
            );

          const right = [easy_quality, easy_cost, hard_group].filter(
            (row) => row.right,
          ).length;
          const sum = easy.cost + hard.cost;
          expect(result.line, key).toMatch(
            new RegExp(`^${right} of 3 goals\\.`),
          );
          expect(result.line, key).toContain(
            `It costs ${Number.isInteger(sum) ? whole(sum) : cents(sum)}`,
          );
          const wrongInLine = /(\d+) wrong answers/.exec(result.line);
          if (wrongInLine)
            expect(Number(wrongInLine[1]), key).toBe(easy.wrong + hard.wrong);
          if (result.goalReached) goals.push(key);
        }
    expect(total).toBe(8);
    expect(goals).toEqual(["tenth|order_data|big_model"]);
  });

  it("sends people to lower effort on one model before they build a cascade", () => {
    const win = run(
      CASCADE_LAB,
      {
        small_model: "tenth",
        answer_check: "order_data",
        hard_route: "big_model",
      },
      "all_three",
    );
    expect(win.note).toMatch(/^Before you build this, test the big model alone/);
  });
});

describe("Step 4: three decisions, each with its sum", () => {
  const walk = read("ccdvp_forecast_s4_shared_cache") as Walkthrough;
  const choice = (stage: number, id: string) =>
    walk.stages[stage].choices.find((c) => c.choice_id === id)!
      .consequence_markdown;

  it("one workspace or thirty: 30 writes against one write and 29 reads", () => {
    const write = (10_000 * PRICE.write5m) / M;
    const readCost = (10_000 * PRICE.read) / M;
    expect(choice(0, "workspace_each")).toContain(cents(30 * write));
    for (const id of ["one_workspace", "key_each"])
      expect(choice(0, id), id).toContain(
        `about ${cents(write + 29 * readCost)}`,
      );
  });

  it("a question every 20 minutes: five minutes, one hour or no cache", () => {
    const write = (10_000 * PRICE.write5m) / M;
    const longWrite = (10_000 * PRICE.write1h) / M;
    const readCost = (10_000 * PRICE.read) / M;
    expect(choice(1, "search_the_prompt")).toContain(cents(30 * write));
    expect(choice(1, "no_cache")).toContain(
      cents((30 * 10_000 * PRICE.input) / M),
    );
    expect(choice(1, "one_hour")).toContain(
      `about ${cents(longWrite + 29 * readCost)} a day`,
    );
  });

  it("the night job: the batch wins just above about 93% cache reads", () => {
    const rest = 500 * PRICE.input + 200 * PRICE.output;
    const today =
      (50_000 * PRICE.write5m + 999 * 50_000 * PRICE.read + 1_000 * rest) / M;
    const batch = (share: number) =>
      (0.5 *
        1_000 *
        (50_000 * (share * PRICE.read + (1 - share) * PRICE.write5m) + rest)) /
      M;
    expect(Math.round(today)).toBe(8);
    expect(choice(2, "move_all")).toContain(cents(batch(0.98)));
    expect(choice(2, "move_all")).toContain(
      `${whole(batch(0.3))} instead of ${whole(today)}`,
    );
    expect(choice(2, "stay")).toContain(cents(batch(0.98)));
    expect(today - batch(0.98)).toBeLessThan(3);
    expect(batch(0.94)).toBeLessThan(today);
    expect(batch(0.925)).toBeGreaterThan(today);
    expect(choice(2, "trial_batch")).toContain("93%");
    // With one-hour writes, the batch needs about 96%.
    const longer = (share: number) =>
      batch(share) +
      (0.5 * 1_000 * 50_000 * (1 - share) * (PRICE.write1h - PRICE.write5m)) /
        M;
    expect(longer(0.955)).toBeGreaterThan(today);
    expect(longer(0.96)).toBeLessThan(today);
  });
});

describe("Quiz and recall twins", () => {
  const check = (assetId: string) => read(assetId) as Check;
  const correct = (assetId: string) => {
    const { options, server_only } = check(assetId);
    return options!
      .filter((o) => server_only!.correct_option_ids.includes(o.option_id))
      .map((option) => option.label);
  };

  it("asks with the same kinds of choices in a quiz question and its twin", () => {
    const sorted = (assetId: string) =>
      check(assetId)
        .options!.map((option) => option.label)
        .sort();
    expect(sorted("ccdvp_forecast_quiz_1_twin")).toEqual(
      sorted("ccdvp_forecast_quiz_1"),
    );
    expect(
      sorted("ccdvp_forecast_quiz_3_twin").map((label) =>
        label.replace("office", "dentist"),
      ),
    ).toEqual(sorted("ccdvp_forecast_quiz_3"));
  });

  it("turns the facts around, so that the answer of the quiz is wrong in the twin", () => {
    // Quiz 1: a new first line and a new check. Twin: a new model.
    expect(correct("ccdvp_forecast_quiz_1")).toEqual([
      "How much of the input is read from the cache",
      "How many answers need a second try",
    ]);
    expect(correct("ccdvp_forecast_quiz_1_twin")).toEqual([
      "How many input tokens one question has",
    ]);
    // Quiz 2: the small model is good at one kind of notes. Twin: it's weak on all letters.
    expect(correct("ccdvp_forecast_quiz_2")[0]).toMatch(/printed/);
    expect(correct("ccdvp_forecast_quiz_2_twin")[0]).toMatch(/less effort/);
  });

  it.each([
    { assetId: "ccdvp_forecast_quiz_3", alone: 120, together: 3, latest: 4 },
    {
      assetId: "ccdvp_forecast_quiz_3_twin",
      alone: 300,
      together: 20,
      latest: 20,
    },
  ])(
    "$assetId: the stored answer is the cheapest of the four",
    ({ assetId, alone, together, latest }) => {
      const customers = alone / together;
      expect(check(assetId).prompt_markdown).toContain(
        customers === 40 ? "40 dentists" : "15 tax offices",
      );
      // What 100 questions pay for the start, in units of the normal input price.
      const cost = (label: string) => {
        const shared = label.startsWith("One workspace");
        const hour = label.endsWith("one hour");
        const write = (hour ? PRICE.write1h : PRICE.write5m) / PRICE.input;
        const alive = (shared ? latest : alone) < (hour ? 60 : 5);
        return alive
          ? write + (99 * PRICE.read) / PRICE.input
          : 100 * write;
      };
      const labels = check(assetId).options!.map((option) => option.label);
      const cheapest = [...labels].sort((a, b) => cost(a) - cost(b))[0];
      expect(correct(assetId)).toEqual([cheapest]);
      expect(new Set(labels).size).toBe(4);
    },
  );
});
