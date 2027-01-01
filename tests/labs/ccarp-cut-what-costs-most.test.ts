import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import {
  createLabPlayer,
  runWidgetAssetQaDryRun,
} from "@/lib/content/qa/rpc-dry-run";
import { WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import type {
  OrderAction,
  OrderDraft,
  OrderScreen,
} from "@/lib/labs/request-lab/order/types";
import { conditionHolds, listCombinations } from "@/lib/labs/shared/settings";
import type { ChangeAFactLab } from "@/lib/labs/what-if-lab/change-a-fact/schema";
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from "@/lib/labs/what-if-lab/change-a-fact/types";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";
import type { LabAsset } from "./lab-samples";

/**
 * Ticket #260: every combination of the three labs of `ccarp-cut-what-costs-most`, checked against
 * sums that this file makes itself from the official prices (read on 2027-01-01):
 *   - Step 2 (`ccarp_cut_packaging_lab`): 2 x 2 x 2 x 2 = 16
 *   - Step 3 (`ccarp_cut_order_lab`): 3! = 6
 *   - Step 4 (`ccarp_cut_shops_lab`): 4 x 3 x 2 = 24
 */

const PACKAGING_LAB = "ccarp_cut_packaging_lab";
const ORDER_LAB = "ccarp_cut_order_lab";
const SHOPS_LAB = "ccarp_cut_shops_lab";

/** Prices of one token, where 1 is the price of one normal input token. */
const INPUT = 1;
const OUTPUT = 5;
const READ = 0.1;
const LIFETIMES = {
  minutes5: { minutes: 5, write: 1.25 },
  hour1: { minutes: 60, write: 2 },
} as const;

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccar-p/assets/ccarp-model-and-request/${assetId}.yaml`,
  );
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(file, "utf8")),
  ) as LabAsset;
}

const open = <Player>(assetId: string) =>
  createLabPlayer(readAsset(assetId)) as unknown as Player;

describe("Cut the part you pay for most: QA dry runs", () => {
  it.each([PACKAGING_LAB, ORDER_LAB, SHOPS_LAB])(
    "%s passes the dry run",
    (assetId) => {
      const report = runWidgetAssetQaDryRun(readAsset(assetId));
      expect(report.errors).toEqual([]);
      expect(report.ok).toBe(true);
    },
  );
});

describe("Step 2: find the right place for a long text (16 combinations)", () => {
  const FACTS = ["length", "wording", "pace", "need"] as const;
  type Fact = (typeof FACTS)[number];
  type Facts = Record<Fact, FactState>;
  type Place = "minutes" | "hour" | "demand" | "plain";
  type Player = LabPlayer<
    ChangeAFactScreen,
    ChangeAFactDraft,
    ChangeAFactAction
  >;

  const lab = (readAsset(PACKAGING_LAB) as unknown as { lab: ChangeAFactLab })
    .lab;
  const ALL = listCombinations(
    FACTS.map((id): [string, string[]] => [id, ["start", "other"]]),
  ) as Facts[];
  const flip = (facts: Facts, id: Fact): Facts => ({
    ...facts,
    [id]: facts[id] === "start" ? "other" : "start",
  });
  const bestOf = (facts: Facts) => {
    const rows = lab.results.filter((row) => conditionHolds(row.when, facts));
    expect(rows, JSON.stringify(facts)).toHaveLength(1);
    return rows[0].best;
  };

  /** What 100 requests pay for the guide in each place. */
  function costs(facts: Facts): Record<Place, number> {
    const requests = 100;
    const length = facts.length === "start" ? 8_000 : 20_000;
    const gap = facts.pace === "start" ? 20 : 1;
    const users = facts.need === "start" ? 1 : 99;
    const same = facts.wording === "start";
    const cached = ({ minutes, write }: { minutes: number; write: number }) => {
      const canRead = same && gap < minutes;
      return (
        length * (canRead ? write + (requests - 1) * READ : requests * write)
      );
    };
    const description = 100;
    // Loading the text takes one more request, which reads the rest again (5,000 tokens, cached).
    const oneMoreRequest = 5_000 * READ;
    return {
      minutes: cached(LIFETIMES.minutes5),
      hour: cached(LIFETIMES.hour1),
      demand: requests * description + users * (length + oneMoreRequest),
      plain: requests * length * INPUT,
    };
  }

  it("gives the tag to the cheapest place in all 16", () => {
    expect(ALL).toHaveLength(16);
    for (const facts of ALL) {
      const all = costs(facts);
      const cheapest = (Object.keys(all) as Place[]).sort(
        (a, b) => all[a] - all[b],
      )[0];
      expect(bestOf(facts), JSON.stringify(facts)).toBe(cheapest);
    }
  });

  it("never moves the tag when only the length of the guide changes", () => {
    for (const facts of ALL)
      expect(bestOf(flip(facts, "length"))).toBe(bestOf(facts));
  });

  it("leaves only C at the deciding sentence when the case is read from the top", () => {
    const read: Partial<Facts> = {};
    const left = FACTS.map((id) => {
      read[id] = "start";
      return [
        ...new Set(ALL.filter((f) => conditionHolds(read, f)).map(bestOf)),
      ].sort();
    });
    expect(left).toEqual([
      ["demand", "hour", "minutes", "plain"],
      ["demand", "hour", "minutes"],
      ["demand", "hour"],
      ["demand"],
    ]);
    for (const sentence of lab.sentences) {
      const player = open<Player>(PACKAGING_LAB);
      expect(player.screen.bestAnswerId).toBe("demand");
      player.act({ type: "click_sentence", sentenceId: sentence.id });
      expect(player.screen.solved, sentence.id).toBe(sentence.id === "need");
    }
  });

  it("has one solving switch in each round, and every reply names the right letter", () => {
    const letter = (id: string) =>
      "ABCD"[lab.answers.findIndex((answer) => answer.id === id)];
    let facts: Facts = {
      length: "start",
      wording: "start",
      pace: "start",
      need: "start",
    };
    const solved: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === "trick") {
        facts = flip(facts, round.switches as Fact);
        solved.push(`trick:${bestOf(facts)}`);
        continue;
      }
      expect(round.task).toContain(`so that ${letter(round.target)} becomes`);
      const solving = FACTS.filter(
        (id) => bestOf(flip(facts, id)) === round.target,
      );
      expect(solving, round.task).toHaveLength(1);
      for (const id of FACTS.filter((fact) => fact !== solving[0])) {
        const best = bestOf(flip(facts, id));
        const words =
          best === bestOf(facts)
            ? new RegExp(`${letter(best)} stays the best answer`)
            : new RegExp(`The tag (moves|goes back) to ${letter(best)}\\.`);
        expect(round.replies[id], `${round.task} ${id}`).toMatch(words);
      }
      facts = flip(facts, solving[0]);
      solved.push(`${solving[0]}:${round.target}`);
    }
    expect(solved).toEqual([
      "need:hour",
      "pace:minutes",
      "trick:minutes",
      "wording:plain",
    ]);
  });

  it("can be played to the end and then lets the Learner try all 16", () => {
    const player = open<Player>(PACKAGING_LAB);
    player.act({ type: "click_sentence", sentenceId: "need" });
    for (const action of [
      { type: "switch_fact", factId: "need", to: "other" },
      { type: "switch_fact", factId: "pace", to: "other" },
      { type: "pick_answer", answerId: "minutes" },
      { type: "switch_fact", factId: "wording", to: "other" },
    ] as const) {
      player.act({ type: "next" });
      player.act(action);
      expect(player.screen.reply?.tone).not.toBe("wrong");
    }
    expect(player.completed).toBe(true);
    if (player.screen.phase !== "free") player.act({ type: "next" });
    for (const facts of ALL) {
      for (const id of FACTS)
        player.act({ type: "switch_fact", factId: id, to: facts[id] });
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(
        bestOf(facts),
      );
    }
  });
});

describe("Step 3: keep the start of a long chat the same (6 orders)", () => {
  type Player = LabPlayer<OrderScreen, OrderDraft, OrderAction>;
  const TOKENS: Record<string, number> = {
    tools: 2_000,
    clock: 20,
    rules: 5_000,
    history: 11_000,
    style: 20,
    question: 30,
  };
  const CHANGES = new Set(["clock", "question"]);
  const ORDERS = [
    ["clock", "rules", "style"],
    ["clock", "style", "rules"],
    ["rules", "clock", "style"],
    ["style", "clock", "rules"],
    ["rules", "style", "clock"],
    ["style", "rules", "clock"],
  ];

  it("opens with the changing value right after the tools, and marks the first four parts", () => {
    const player = open<Player>(ORDER_LAB);
    expect(player.draft.order).toEqual(ORDERS[0]);
    expect(player.completed).toBe(false);
  });

  it.each(ORDERS.map((order) => [order]))(
    "%j reuses exactly the parts before the first change",
    (order) => {
      const [first, second, last] = order;
      const request = ["tools", first, second, "history", last, "question"];
      const firstChange = request.findIndex((id) => CHANGES.has(id));
      // The last of the four marks stands after the fourth part.
      const reused = request.slice(0, Math.min(firstChange, 4));

      const player = open<Player>(ORDER_LAB);
      player.act({ type: "send" }, { order, moved: false });
      player.act({ type: "send" });
      expect([...(player.screen.fromCache ?? [])].sort()).toEqual(
        [...reused].sort(),
      );

      const sum = (ids: string[]) =>
        ids.reduce((total, id) => total + TOKENS[id], 0);
      // What stands after the old messages was part of the last message too, so it is there twice.
      const rest = request.slice(4);
      const rate = (100 * sum(reused)) / (sum(request) + sum(rest));
      const shown = Number(
        /(?:about|almost) (\d+)%/.exec(JSON.stringify(player.screen))![1],
      );
      expect(shown, `${shown} for ${rate}`).toBe(Math.round(rate / 10) * 10);
      expect(player.completed).toBe(last === "clock");
    },
  );
});

describe("Step 4: pick the cut that saves most (24 combinations)", () => {
  type Player = LabPlayer<
    GuessAndRunScreen,
    GuessAndRunDraft,
    GuessAndRunAction
  >;
  const CUTS = {
    nothing: { start: 24_000, record: 6_000, reply: 300, right: 187 },
    skill: { start: 24_000 - 6_000, record: 6_000, reply: 300, right: 187 },
    trim: { start: 24_000 - 3_000, record: 2_000, reply: 300, right: 189 },
    shorter: { start: 24_000, record: 6_000, reply: 150, right: 171 },
  } as const;
  type Cut = keyof typeof CUTS;
  type Lifetime = "off" | keyof typeof LIFETIMES;
  const SHOPS = { busy: (24 * 60) / 20_000, quiet: 20 } as const;
  const DOLLARS_PER_MILLION = 2;

  function bill(cut: Cut, lifetime: Lifetime, clock: string, gap: number) {
    const { start, record, reply } = CUTS[cut];
    let price: number = INPUT;
    if (lifetime !== "off") {
      const { minutes, write } = LIFETIMES[lifetime];
      price = clock === "after" && gap < minutes ? READ : write;
    }
    const parts = [start * price, record * INPUT, reply * OUTPUT].map(
      Math.round,
    );
    return { parts, total: parts.reduce((a, b) => a + b, 0) };
  }
  const number = (value: number) => value.toLocaleString("en-US");

  function run(cut: string, lifetime: string, clock: string) {
    const player = open<Player>(SHOPS_LAB);
    player.act(
      { type: "run" },
      { settings: { cut, lifetime, clock }, guess: "one_or_two" },
    );
    expect(player.completed).toBe(player.screen.run!.goalReached);
    return player.screen.run!;
  }

  it("opens on the cut that looks best, and both shops pay too much", () => {
    const opening = { cut: "skill", lifetime: "minutes5", clock: "before" };
    expect(open<Player>(SHOPS_LAB).draft.settings).toEqual(opening);
    const { rows } = run("skill", "minutes5", "before");
    expect([rows.busy.right, rows.quiet.right, rows.answers.right]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("shows the worked-out bill and the right marks for all 24, and one setup wins", () => {
    const wins: string[] = [];
    let total = 0;
    for (const cut of Object.keys(CUTS) as Cut[]) {
      for (const lifetime of ["off", "minutes5", "hour1"] as const) {
        for (const clock of ["before", "after"]) {
          total += 1;
          const key = `${cut}|${lifetime}|${clock}`;
          const result = run(cut, lifetime, clock);
          let right = 0;
          for (const shop of ["busy", "quiet"] as const) {
            const { parts, total: units } = bill(
              cut,
              lifetime,
              clock,
              SHOPS[shop],
            );
            const day = Math.round(
              (units * 20_000 * DOLLARS_PER_MILLION) / 1_000_000,
            );
            const { text, right: ok } = result.rows[shop];
            const perDay = shop === "busy" ? `, $${number(day)} a day` : "";
            const [start, record, reply] = parts.map(number);
            expect(text, `${key} ${shop}`).toContain(
              `${number(units)} units a call${perDay}. ` +
                `Start ${start}, order record ${record}, reply ${reply}. `,
            );
            expect(ok, `${key} ${shop}`).toBe(units < 7_000);
            right += Number(ok);
          }
          expect(result.rows.answers.text, key).toContain(
            `${CUTS[cut].right} of 200 are right.`,
          );
          expect(result.rows.answers.right, key).toBe(CUTS[cut].right >= 185);
          right += Number(result.rows.answers.right);

          expect(result.line, key).toMatch(new RegExp(`^${right} of 3 right`));
          expect(result.goalReached, key).toBe(right === 3);
          if (result.goalReached) wins.push(key);
        }
      }
    }
    expect(total).toBe(24);
    expect(wins).toEqual(["trim|hour1|after"]);
  });

  it("names the size of each cut, so that it can be multiplied before the first run", () => {
    const asset = readAsset(SHOPS_LAB) as unknown as {
      lab: { controls: { options: { id: string; label: string }[] }[] };
    };
    const label = (id: Cut) =>
      asset.lab.controls[0].options.find((option) => option.id === id)!.label;
    const { nothing } = CUTS;
    expect(label("skill")).toContain(
      `${number(nothing.start - CUTS.skill.start)} tokens`,
    );
    expect(label("trim")).toContain(
      `${number(nothing.record - CUTS.trim.record)} tokens`,
    );
    expect(label("shorter")).toContain(
      `${number(nothing.reply - CUTS.shorter.reply)} tokens`,
    );
  });

  it("gives true numbers in the sentences of the box", () => {
    const units = (
      cut: Cut,
      lifetime: Lifetime,
      clock: string,
      shop: keyof typeof SHOPS,
    ) => bill(cut, lifetime, clock, SHOPS[shop]).total;
    const win = run("trim", "hour1", "after");
    expect(win.line).toContain(
      `${number(units("trim", "hour1", "after", "busy"))} units`,
    );
    expect(win.why).toContain("saves 4,000 units, and the old rules just 300");
    expect(CUTS.nothing.record - CUTS.trim.record).toBe(4_000);
    expect((CUTS.nothing.start - CUTS.trim.start) * READ).toBe(300);
    const now = units("nothing", "hour1", "after", "busy");
    expect(now - units("skill", "hour1", "after", "busy")).toBe(600);
    expect(now - units("shorter", "hour1", "after", "busy")).toBe(750);

    const day = (value: number) =>
      (value * 20_000 * DOLLARS_PER_MILLION) / 1_000_000;
    expect(win.note).toContain(`$${day(5_600)} a day`);
    expect(win.note).toContain(
      `$${number(day(units("skill", "minutes5", "before", "busy")))}`,
    );
    const calls = (24 * 60) / SHOPS.quiet;
    const saved =
      units("skill", "minutes5", "before", "quiet") -
      units("trim", "hour1", "after", "quiet");
    expect(win.note).toContain(`just ${calls} calls a day`);
    expect((saved * calls * DOLLARS_PER_MILLION) / 1_000_000).toBeCloseTo(
      3.5,
      1,
    );
    expect(win.note).toContain("about $3.50");
    const times =
      units("trim", "minutes5", "after", "quiet") /
      units("trim", "minutes5", "after", "busy");
    expect(Math.round(times)).toBe(5);

    // "The start costs more than the order record and the reply together" without a cache.
    for (const cut of ["nothing", "skill", "trim"] as const) {
      const [start, record, reply] = bill(cut, "off", "after", 20).parts;
      expect(start).toBeGreaterThan(record + reply);
    }
  });
});
