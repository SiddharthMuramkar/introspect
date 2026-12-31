import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { createLabPlayer } from "@/lib/content/qa/rpc-dry-run";
import { WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import type { LabSettings } from "@/lib/labs/shared/settings";
import { evaluateRun } from "@/lib/labs/what-if-lab/guess-and-run/evaluate";
import type { GuessAndRunLab } from "@/lib/labs/what-if-lab/guess-and-run/schema";
import { guessAndRunForm } from "@/lib/labs/what-if-lab/guess-and-run/server";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";

/**
 * Ticket #233: every combination of the two labs in `ccdvf-handle-api-errors` (12 + 18). The numbers
 * in the wait lab come from a small simulation here, so the texts can't drift from what they claim.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = "content/courses/ccdv-f/assets/ccdvf-requests";

function open(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(file, "utf8")),
  );
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(assetId: string, settings: LabSettings, guess: string) {
  const { lab, newPlayer } = open(assetId);
  const player = newPlayer();
  player.act({ type: "run" }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

const rightRows = (rows: Record<string, { right: boolean }>) =>
  Object.values(rows).filter((row) => row.right).length;

describe("ccdvf_errors_wait_lab: 3 × 2 × 2 = 12 combinations", () => {
  const ASSET = "ccdvf_errors_wait_lab";
  const PAUSES = ["none", "fixed", "smart"] as const;
  type Pause = (typeof PAUSES)[number];

  /** One call after another. An error lasts `clearsAt` seconds, or forever. */
  function simulate(o: {
    pause: Pause;
    capTries: boolean;
    sdkLeftOn: boolean;
    clearsAt: number;
    retryAfter?: number;
  }) {
    const MAX_CALLS = 1000;
    let time = 0;
    let calls = 0;
    let early = 0;
    let notBefore = 0;
    for (let tries = 1; !o.capTries || tries <= 5; tries += 1) {
      for (let attempt = 0; attempt < (o.sdkLeftOn ? 3 : 1); attempt += 1) {
        if (attempt > 0) time += o.retryAfter ?? 0.5 * 2 ** (attempt - 1);
        calls += 1;
        if (time < notBefore) early += 1;
        if (time >= o.clearsAt)
          return { calls, early, time, answer: true, stopped: true };
        if (calls >= MAX_CALLS)
          return { calls, early, time, answer: false, stopped: false };
        if (o.retryAfter) notBefore = time + o.retryAfter;
        // A request takes a moment, so a loop without a pause sends hundreds of calls a minute
        if (o.pause === "none" && !o.sdkLeftOn) time += 0.2;
      }
      if (o.pause === "fixed") time += 1;
      if (o.pause === "smart") time += o.retryAfter ?? 5 * 2 ** (tries - 1);
    }
    return { calls, early, time, answer: false, stopped: true };
  }

  it("opens with no pause, no limit and the SDK under a second loop, which fails every row", () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      pause: "none",
      limit_group: { cap_tries: false },
      sdk: "left_on",
    });
    expect(player.screen.run).toBeNull();
    expect(rightRows(run(ASSET, player.draft.settings, "none_well").rows)).toBe(
      0,
    );
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it("matches the simulation in every combination and reaches the goal in exactly one", () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const pause of PAUSES) {
      for (const capTries of [false, true]) {
        for (const sdk of ["left_on", "one_budget"] as const) {
          count += 1;
          const settings = { pause, limit_group: { cap_tries: capTries }, sdk };
          const label = JSON.stringify(settings);
          const { rows, goalReached, line } = run(ASSET, settings, "some");
          const base = { pause, capTries, sdkLeftOn: sdk === "left_on" };

          const limited = simulate({ ...base, clearsAt: 60, retryAfter: 20 });
          const busy = simulate({ ...base, clearsAt: 60 });
          const spend = simulate({ ...base, clearsAt: Infinity });

          expect(rows.limited.right, label).toBe(
            limited.answer && limited.early === 0 && limited.calls <= 5,
          );
          expect(rows.busy.right, label).toBe(busy.answer && busy.calls <= 5);
          expect(rows.spend_cap.right, label).toBe(
            spend.stopped && spend.calls <= 5,
          );

          for (const [row, sim] of [
            [rows.limited, limited],
            [rows.busy, busy],
          ] as const) {
            expect(/^An answer/.test(row.text), `${label}: ${row.text}`).toBe(
              sim.answer,
            );
            if (sim.calls <= 15) {
              expect(row.text, label).toMatch(new RegExp(`\\b${sim.calls}\\b`));
            } else if (sim.calls >= 200) {
              expect(row.text, label).toContain("hundreds of calls");
            } else if (sim.calls >= 100) {
              expect(row.text, label).toContain("more than 100 calls");
            } else {
              const about = Number(/about (\d+) calls/.exec(row.text)?.[1]);
              expect(
                Math.abs(about - sim.calls),
                `${label}: ${sim.calls}`,
              ).toBeLessThanOrEqual(5);
            }
          }
          if (spend.stopped) {
            expect(rows.spend_cap.text, label).toContain(
              `after ${spend.calls} calls`,
            );
          } else {
            expect(rows.spend_cap.text, label).toContain("never stops");
          }

          const right = rightRows(rows);
          expect(line, label).toMatch(
            [/^None goes/, /^One of three/, /^Two of three/, /^All three/][
              right
            ],
          );
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(12);
    expect(goals).toEqual([
      { pause: "smart", limit_group: { cap_tries: true }, sdk: "one_budget" },
    ]);
  });
});

describe("ccdvf_errors_way_out_lab: 3 × 3 × 2 = 18 combinations", () => {
  const ASSET = "ccdvf_errors_way_out_lab";

  it("opens on sending every request again, which fails every row", () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      overload: "at_once",
      invalid: "again",
      timeout: "again",
    });
    const { rows, why } = run(ASSET, player.draft.settings, "nobody");
    expect(rightRows(rows)).toBe(0);
    // The sum in the sentence is the sum of the calls in the rows
    const calls = Object.values(rows).map((row) =>
      Number(/^(\d+) calls/.exec(row.text)![1]),
    );
    expect(why).toContain(`${calls.reduce((a, b) => a + b, 0)} calls`);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(18 + 1);
  });

  it("gives each traveler an answer only from the way out that fits, and reaches the goal once", () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const overload of ["at_once", "wait_then_model", "change_request"]) {
      for (const invalid of ["again", "other_model", "fix"]) {
        for (const timeout of ["again", "stream"]) {
          count += 1;
          const settings = { overload, invalid, timeout };
          const label = JSON.stringify(settings);
          const { rows, goalReached, line } = run(ASSET, settings, "some");
          expect(rows.city_plan.right, label).toBe(
            overload === "wait_then_model",
          );
          expect(rows.visa_photo.right, label).toBe(invalid === "fix");
          expect(rows.long_report.right, label).toBe(timeout === "stream");
          for (const row of Object.values(rows)) {
            expect(row.text, label).toMatch(/^\d calls/);
            expect(/No (answer|report)\.$/.test(row.text), label).toBe(
              !row.right,
            );
          }
          expect(line, label).toMatch(
            [/^Nobody/, /^One of three/, /^Two of three/, /^All three/][
              rightRows(rows)
            ],
          );
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(18);
    expect(goals).toEqual([
      { overload: "wait_then_model", invalid: "fix", timeout: "stream" },
    ]);
  });
});
