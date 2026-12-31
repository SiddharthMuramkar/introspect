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
 * Ticket #250: every combination of the two labs of `ccdvf-find-the-cost`.
 *   - Step 2 (`ccdvf_cost_fix_driver_lab`): 4 x 4 x 4 = 64
 *   - Step 3 (`ccdvf_cost_task_budget_lab`): 2 x 3 = 6
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const FIX_LAB = "ccdvf_cost_fix_driver_lab";
const BUDGET_LAB = "ccdvf_cost_task_budget_lab";

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-f/assets/ccdvf-model-and-cost/${assetId}.yaml`,
  );
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(file, "utf8")),
  ) as LabAsset;
}

function open(assetId: string): Player {
  return createLabPlayer(readAsset(assetId)) as unknown as Player;
}

function run(assetId: string, settings: Record<string, string>, guess: string) {
  const player = open(assetId);
  player.act({ type: "run" }, { settings, guess });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

describe("Find what makes the bill big: QA dry runs", () => {
  it.each([FIX_LAB, BUDGET_LAB])("%s passes the dry run", (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe("Step 2: pick the fix for the biggest line (64 combinations)", () => {
  const FIXES = ["cache", "batch", "shorter", "smaller"] as const;
  type Fix = (typeof FIXES)[number];
  type Bill = { input: number; write: number; read: number; output: number };

  // List prices per million tokens, read on the pricing page on 2026-12-31.
  const OPUS: Bill = { input: 4, write: 5, read: 0.2, output: 20 };
  const SONNET: Bill = { input: 2, write: 2.5, read: 0.1, output: 10 };
  const dollars = (tokens: Bill, price: Bill) =>
    tokens.input * price.input +
    tokens.write * price.write +
    tokens.read * price.read +
    tokens.output * price.output;

  // Millions of tokens per job, from the tutor notes of the lab.
  const bill = (input: number, output: number, write = 0, read = 0): Bill => ({
    input,
    write,
    read,
    output,
  });
  const JOBS = {
    staff_chat: {
      now: bill(25.5, 0.2),
      cache: bill(0.5, 0.2, 1, 24),
      shorter: bill(25.5, 0.1),
      right: "cache",
    },
    nightly_reports: {
      now: bill(20.5, 1.5),
      cache: bill(20.5, 1.5),
      shorter: bill(20.5, 0.75),
      right: "batch",
    },
    letters: {
      now: bill(1, 2),
      cache: bill(1, 2),
      shorter: bill(1, 0.6),
      right: "shorter",
    },
  } as const;
  type JobId = keyof typeof JOBS;
  const JOB_IDS = Object.keys(JOBS) as JobId[];

  function cost(job: JobId, fix: Fix | "now"): number {
    const { now, cache, shorter } = JOBS[job];
    if (fix === "cache") return dollars(cache, OPUS);
    if (fix === "shorter") return dollars(shorter, OPUS);
    if (fix === "batch") return dollars(now, OPUS) / 2;
    return dollars(now, fix === "smaller" ? SONNET : OPUS);
  }

  it("opens with the smaller model on all three jobs: every bill falls, no job is right", () => {
    const player = open(FIX_LAB);
    const opening = {
      chat_fix: "smaller",
      reports_fix: "smaller",
      letters_fix: "smaller",
    };
    expect(player.draft.settings).toEqual(opening);
    const result = run(FIX_LAB, opening, "none");
    expect(result.goalReached).toBe(false);
    expect(result.line).toBe("0 of 3 right, but all bills fall by half.");
    for (const job of JOB_IDS) {
      expect(result.rows[job].right, job).toBe(false);
      expect(cost(job, "smaller") * 2, job).toBeCloseTo(cost(job, "now"));
    }
  });

  it("shows the worked-out bill, the right marks and the right result for all 64", () => {
    const goals: string[] = [];
    let total = 0;
    for (const chat of FIXES) {
      for (const reports of FIXES) {
        for (const letters of FIXES) {
          total += 1;
          const key = `${chat}|${reports}|${letters}`;
          const chosen: Record<JobId, Fix> = {
            staff_chat: chat,
            nightly_reports: reports,
            letters,
          };
          const result = run(
            FIX_LAB,
            { chat_fix: chat, reports_fix: reports, letters_fix: letters },
            "one_or_two",
          );

          for (const job of JOB_IDS) {
            const before = `$${Math.round(cost(job, "now"))}`;
            const after = `$${Math.round(cost(job, chosen[job]))}`;
            const verb = before === after ? "stays" : "falls to";
            const row = result.rows[job];
            expect(row.text.replace("to about", "to"), `${key} ${job}`).toMatch(
              `${before} ${verb} ${after}.`,
            );
            expect(row.right, `${key} ${job}`).toBe(
              chosen[job] === JOBS[job].right,
            );
          }

          const right = JOB_IDS.filter(
            (job) => chosen[job] === JOBS[job].right,
          ).length;
          expect(result.line, key).toMatch(new RegExp(`^${right} of 3 right`));
          expect(result.goalReached, key).toBe(right === 3);
          if (result.goalReached) goals.push(key);
        }
      }
    }
    expect(total).toBe(64);
    expect(goals).toEqual(["cache|batch|shorter"]);
  });

  it("names the right total before and after", () => {
    const sum = (pick: (job: JobId) => Fix | "now") =>
      Math.round(JOB_IDS.reduce((acc, job) => acc + cost(job, pick(job)), 0));
    const result = run(
      FIX_LAB,
      { chat_fix: "cache", reports_fix: "batch", letters_fix: "shorter" },
      "all_three",
    );
    expect(result.line).toContain(
      `from $${sum(() => "now")} to about $${sum((job) => JOBS[job].right)}.`,
    );
  });
});

describe("Step 3: give a long run a budget (6 combinations)", () => {
  // [reply limit, budget, ordinary run right, run in circles right]
  const CASES: Array<[string, string, boolean, boolean]> = [
    ["high", "no_budget", true, false],
    ["high", "too_small", false, true],
    ["high", "just_above", true, true],
    ["low", "no_budget", false, false],
    ["low", "too_small", false, true],
    ["low", "just_above", false, true],
  ];

  it("opens with one fault: just the run in circles fails", () => {
    expect(open(BUDGET_LAB).draft.settings).toEqual({
      reply_limit: "high",
      run_budget: "no_budget",
    });
  });

  it.each(CASES)(
    "max_tokens %s, task budget %s",
    (replyLimit, budget, ordinary, circling) => {
      const result = run(
        BUDGET_LAB,
        { reply_limit: replyLimit, run_budget: budget },
        "one",
      );
      expect(result.rows.ordinary_run.right).toBe(ordinary);
      expect(result.rows.circling_run.right).toBe(circling);
      expect(result.line).toMatch(
        new RegExp(`^${Number(ordinary) + Number(circling)} of 2 right`),
      );
      expect(result.goalReached).toBe(ordinary && circling);

      // A low reply limit cuts a reply off, and that reply is still paid for.
      if (replyLimit === "low" && budget !== "too_small") {
        expect(result.rows.ordinary_run.text).toContain("stop_reason");
        expect(result.rows.ordinary_run.text).toContain("you still pay");
      }
      // A task budget is advice: the run ends a little past it.
      const ended = /stops at (\d+),000 tokens/.exec(
        result.rows.circling_run.text,
      );
      if (budget === "no_budget") expect(ended).toBeNull();
      else
        expect(Number(ended![1])).toBeGreaterThan(
          budget === "too_small" ? 20 : 100,
        );
    },
  );

  it("says next to the win that a fixed limit needs a stop in your own code", () => {
    const win = run(
      BUDGET_LAB,
      { reply_limit: "high", run_budget: "just_above" },
      "both",
    );
    expect(win.note).toMatch(/only advice.*in your own code/);
  });
});
