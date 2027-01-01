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
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";
import type { LabAsset } from "./lab-samples";

/**
 * Ticket #287: every combination of the queue lab of `ccdvp-share-limits-fairly` (3 x 2 x 2 = 12),
 * and the sums of its budget decisions and its launch plan.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const QUEUE_LAB = "ccdvp_share_s1_queue_lab";
const BUDGET = "ccdvp_share_s3_budget_stop";
const LAUNCH = "ccdvp_share_s4_busiest_minute";

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-p/assets/ccdvp-cost-and-speed/${assetId}.yaml`,
  );
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(file, "utf8")),
  ) as LabAsset;
}

function run(settings: Settings) {
  const player = createLabPlayer(readAsset(QUEUE_LAB)) as unknown as Player;
  player.act({ type: "run" }, { settings, guess: "some" });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

const ABOVE = ["again", "endless", "capped"] as const;
const FIRST = ["arrival", "waiting"] as const;
const SHARE = ["no_share", "half"] as const;
type Settings = {
  above_limit: (typeof ABOVE)[number];
  goes_first: (typeof FIRST)[number];
  share: (typeof SHARE)[number];
};
const ROWS = ["chat", "small_shop", "publisher", "warning"] as const;

const PER_MINUTE = 50;
const QUEUE_MAX = 500;
const LAST_UPLOAD = 20;
const OTHERS_ARRIVE = 10;

const clock = (minute: number) =>
  `${18 + Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;

/** Plays the evening minute by minute for the two kinds of queue (numbers: see `tutor_notes`). */
function evening({ above_limit, goes_first, share }: Settings) {
  type Job = "publisher" | "shop" | "bakery" | "chat";
  const max = above_limit === "capped" ? QUEUE_MAX : Infinity;
  const half = share === "half";
  let queue: Job[] = [];
  let unsent = 0; // documents that the publisher's program still holds back
  let publisherDone = 0;
  let peak = 0;
  let publisherPeak = 0; // from here on, the publisher hears "full"
  const count = (test: (job: Job) => boolean) => queue.filter(test).length;
  const result: {
    chat?: number;
    bakery?: number;
    publisher?: number;
    ahead?: number;
    refused: Set<Job>;
  } = { refused: new Set() };
  const upload = () => {
    while (
      unsent > 0 &&
      queue.length < max &&
      !(half && count((job) => job === "publisher") >= max / 2)
    ) {
      queue.push("publisher");
      unsent -= 1;
    }
  };

  for (let minute = 0; publisherDone < 4_000; minute += 1) {
    if (minute === OTHERS_ARRIVE) {
      for (const job of [
        ...Array<Job>(190).fill("shop"),
        ...Array<Job>(10).fill("bakery"),
      ]) {
        const full = half
          ? count((other) => other !== "publisher") >= max / 2
          : queue.length >= max;
        if (full) result.refused.add(job);
        else queue.push(job);
      }
      if (goes_first === "waiting") result.chat = minute;
      else if (queue.length >= max) result.refused.add("chat");
      else {
        result.ahead = half
          ? count((job) => job !== "publisher")
          : queue.length;
        queue.push("chat");
      }
    }
    if (minute < LAST_UPLOAD) unsent += 200;
    upload();
    peak = Math.max(peak, queue.length);
    publisherPeak = Math.max(
      publisherPeak,
      count((job) => job === "publisher"),
    );

    const room = {
      publisher: half ? PER_MINUTE / 2 : PER_MINUTE,
      others: half ? PER_MINUTE / 2 : PER_MINUTE,
    };
    let left = PER_MINUTE;
    queue = queue.filter((job) => {
      const side = job === "publisher" ? "publisher" : "others";
      if (left === 0 || room[side] === 0) return true;
      // The sums count documents. The one question in the chat isn't part of them.
      if (job !== "chat") {
        left -= 1;
        room[side] -= 1;
      }
      if (job === "publisher") publisherDone += 1;
      // The question leaves at the start of this minute, a document is done at its end.
      if (job === "chat") result.chat = minute;
      if (job === "bakery") result.bakery = minute + 1;
      return false;
    });
    upload();
    if (publisherDone === 4_000) result.publisher = minute + 1;
  }
  return { ...result, peak, publisherPeak };
}

describe("Keep one customer from using everyone's share: QA dry runs", () => {
  it.each([QUEUE_LAB, BUDGET, LAUNCH, "ccdvp_share_s2_where_share_is_kept"])(
    "%s passes the dry run",
    (assetId) => {
      const report = runWidgetAssetQaDryRun(readAsset(assetId));
      expect(report.errors).toEqual([]);
      expect(report.ok).toBe(true);
    },
  );
});

describe("Step 1: one evening rush (12 combinations)", () => {
  const all: Settings[] = ABOVE.flatMap((above_limit) =>
    FIRST.flatMap((goes_first) =>
      SHARE.map((share) => ({ above_limit, goes_first, share })),
    ),
  );

  it("opens with the three settings that help nobody", () => {
    const player = createLabPlayer(readAsset(QUEUE_LAB)) as unknown as Player;
    expect(player.draft.settings).toEqual({
      above_limit: "again",
      goes_first: "arrival",
      share: "no_share",
    });
  });

  it("marks the right rows and has one winner", () => {
    expect(all).toHaveLength(12);
    const winners: string[] = [];
    for (const settings of all) {
      const key = Object.values(settings).join("|");
      const result = run(settings);
      const queued = settings.above_limit !== "again";
      const expected = {
        chat: queued && settings.goes_first === "waiting",
        small_shop: queued && settings.share === "half",
        publisher: queued,
        warning: settings.above_limit === "capped",
      };
      for (const row of ROWS)
        expect(result.rows[row].right, `${key} ${row}`).toBe(expected[row]);
      const right = Object.values(expected).filter(Boolean).length;
      expect(result.line, key).toMatch(new RegExp(`^${right} of 4 right`));
      expect(result.goalReached, key).toBe(right === 4);
      if (right === 4) winners.push(key);
    }
    expect(winners).toEqual(["capped|waiting|half"]);
  });

  it.each(all.filter(({ above_limit }) => above_limit !== "again"))(
    "shows the worked-out times for $above_limit, $goes_first, $share",
    (settings) => {
      const { rows } = run(settings);
      const played = evening(settings);

      expect(rows.publisher.text).toContain(clock(played.publisher!));

      if (settings.goes_first === "waiting") {
        expect(played.chat).toBe(OTHERS_ARRIVE);
      } else if (played.refused.has("chat")) {
        expect(rows.chat.text).toContain("Please try again later");
      } else {
        expect(rows.chat.text).toContain(clock(played.chat!));
        expect(rows.chat.text).toContain(
          `behind ${played.ahead!.toLocaleString("en-US")} documents`,
        );
      }

      const closes = 30;
      if (played.refused.has("bakery")) {
        expect(rows.small_shop.text).toContain('"full"');
        expect(rows.small_shop.right).toBe(false);
      } else {
        expect(rows.small_shop.text).toContain(clock(played.bakery!));
        expect(rows.small_shop.right).toBe(played.bakery! <= closes);
      }

      if (settings.above_limit === "endless")
        expect(played.peak).toBeGreaterThan(3_000);
      else {
        expect(played.peak).toBeLessThanOrEqual(QUEUE_MAX);
        expect(rows.warning.text).toMatch(
          new RegExp(`^From ${played.publisherPeak} .*"full"`),
        );
      }
    },
  );

  it("loses what the limit doesn't let through when requests are sent again at once", () => {
    const failed = (share: Settings["share"]) =>
      run({ above_limit: "again", goes_first: "arrival", share }).rows.publisher
        .text;
    expect(failed("no_share")).toContain(
      `About ${(4_000 - LAST_UPLOAD * PER_MINUTE).toLocaleString("en-US")} documents`,
    );
    expect(failed("half")).toContain(
      `About ${(4_000 - (LAST_UPLOAD * PER_MINUTE) / 2).toLocaleString("en-US")} documents`,
    );
  });
});

describe("Step 3: a budget of $50", () => {
  const COST = 0.5;
  const BUDGET_USD = 50;

  /** One call after the other ends; a free place starts a new call when `mayStart` allows it. */
  function spend(
    calls: number,
    mayStart: (spent: number, running: number) => boolean,
  ): number {
    let spent = 0;
    let running = 0;
    for (;;) {
      while (running < calls && mayStart(spent, running)) running += 1;
      if (running === 0) return spent;
      running -= 1;
      spent += COST;
    }
  }
  const after = (spent: number) => spent < BUDGET_USD;
  const reserve = (spent: number, running: number) =>
    spent + running * 1 + 1 <= BUDGET_USD; // $1 is the highest possible cost of a call

  const text = (choiceId: string) => {
    const asset = readAsset(BUDGET) as unknown as {
      stages: {
        choices: {
          choice_id: string;
          consequence_markdown: string;
          tradeoff_note: string;
        }[];
      }[];
    };
    const choice = asset.stages
      .flatMap((stage) => stage.choices)
      .find(({ choice_id }) => choice_id === choiceId)!;
    return `${choice.consequence_markdown} ${choice.tradeoff_note}`;
  };

  it("shows the worked-out amounts", () => {
    expect(text("read_report")).toContain(`$${BUDGET_USD + 4 * 60}`);
    expect(text("count_after")).toContain(`$${spend(10, after).toFixed(2)}`);
    expect(spend(200, after) - BUDGET_USD).toBe(99.5); // "almost $100 over its budget"
    expect(spend(10, reserve)).toBe(49.5); // "just below $50"
  });

  it("has one calm choice for each decision, and it isn't always in the same place", () => {
    const asset = readAsset(BUDGET) as unknown as {
      stages: { choices: { risk_level: string }[] }[];
    };
    const places = asset.stages.map(({ choices }) => {
      expect(choices.filter((c) => c.risk_level === "low")).toHaveLength(1);
      return choices.findIndex((c) => c.risk_level === "low");
    });
    expect(new Set(places).size).toBeGreaterThan(1);
  });
});

describe("Step 4: the launch plan", () => {
  it("shows the worked-out first minute", () => {
    const limit = 2_000_000; // Claude Sonnet 5.6, Start tier, read on 2027-01-01
    const counted = 10_000 - 8_000;
    expect(((144_000 / 1_440) * counted) / limit).toBe(0.1);
    expect((1_200 * counted) / limit).toBe(1.2);
    // The tempting plan, "five times the average minute", isn't even half of the first minute.
    expect(5 * (144_000 / 1_440) * counted).toBe(1_000_000);
    const { server_only: server } = readAsset(LAUNCH) as unknown as {
      server_only: {
        correct_option_ids: string[];
        per_option_rationales: Record<string, string>;
      };
    };
    expect(server.correct_option_ids).toHaveLength(2);
    expect(server.per_option_rationales[server.correct_option_ids[0]]).toMatch(
      /2,400,000.*2,000,000.*120%.*10%/,
    );
  });
});

describe("The quiz", () => {
  it.each([1, 2, 3])(
    "quiz %i and its twin have four options each and another right answer",
    (number) => {
      type Check = {
        options: { option_id: string; label: string }[];
        server_only: { correct_option_ids: string[] };
      };
      const read = (assetId: string) => {
        const check = readAsset(assetId) as unknown as Check;
        expect(new Set(check.options.map(({ label }) => label)).size).toBe(4);
        expect(check.server_only.correct_option_ids).toHaveLength(1);
        return check.options.find(
          ({ option_id }) =>
            option_id === check.server_only.correct_option_ids[0],
        )!.label;
      };
      const quiz = read(`ccdvp_share_quiz_${number}`);
      const twin = read(`ccdvp_share_quiz_${number}_twin`);
      expect(twin).not.toBe(quiz);
    },
  );

  it("quiz 2 leaves room for the loan app only when the card app is held back", () => {
    const [loan, others] = [60, 2 * 5];
    // The card app takes all that its own limit and the other apps leave.
    const left = (loanLimit: number, cardLimit: number) =>
      Math.min(loanLimit, 100 - others - cardLimit);
    // Half of the limits is too little for the loan app, even while the card app is quiet.
    expect(left(50, 0)).toBeLessThan(loan);
    expect(left(100, 90)).toBeLessThan(loan);
    expect(left(100, 25)).toBeGreaterThanOrEqual(loan);
    const quiz = JSON.stringify(readAsset("ccdvp_share_quiz_2"));
    for (const part of [
      `needs ${loan}% of the bank's tokens`,
      `need ${loan + others}% together`,
      "The other 75% stays free",
    ])
      expect(quiz).toContain(part);
  });

  it("quiz 3 shows the worked-out amounts, in cents", () => {
    const { options, server_only: server } = readAsset(
      "ccdvp_share_quiz_3",
    ) as unknown as {
      options: { option_id: string; label: string }[];
      server_only: {
        correct_option_ids: string[];
        per_option_rationales: Record<string, string>;
      };
    };
    const left = 20_000 - 19_800;
    const [highest, usual, input] = [50, 25, 10];
    const option = (calls: number | "all 30") =>
      options.find(({ label }) => label.startsWith(`Start ${calls} calls`))!
        .option_id;
    const reason = (calls: number | "all 30") =>
      server.per_option_rationales[option(calls)];
    expect(server.correct_option_ids).toEqual([option(left / highest)]);
    expect(reason(left / usual)).toContain(
      `$${(19_800 + (left / usual) * highest) / 100}.`,
    );
    expect(reason(left / input)).toContain(
      `$${(19_800 + (left / input) * usual) / 100}.`,
    );
    expect(reason("all 30")).toContain(
      `$${((19_800 + 30 * usual) / 100).toFixed(2)}.`,
    );
  });
});
