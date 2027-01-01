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

/** #288: every combination of the two labs in ccdvp-choose-the-guards, Step 3 (18) and Step 4 (27). */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccdv-p/assets/ccdvp-security",
);

function openLab(file: string) {
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, file), "utf8")),
  );
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error("Expected a guess_and_run lab");
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function rights(run: NonNullable<GuessAndRunScreen["run"]>) {
  return Object.fromEntries(
    Object.entries(run.rows).map(([id, row]) => [id, row.right]),
  );
}

describe("ccdvp-choose-the-guards Step 3 lab (18 combinations)", () => {
  const open = () => openLab("ccdvp_guards_box_to_work_in.yaml");
  const settingsList = (
    ["live_server", "shell_sandbox", "container_copy"] as const
  ).flatMap((place) =>
    (["all_sites", "short_list", "no_sites"] as const).flatMap((sites) =>
      (["key_inside", "key_proxy"] as const).map((ticket_key) => ({
        place,
        sites,
        ticket_key,
      })),
    ),
  );

  it("plays every combination in the dry run without a problem", () => {
    const { lab, newPlayer } = open();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(settingsList).toHaveLength(18);
    expect(dryRun.played).toHaveLength(18 + 1);
  });

  it("opens on the live server, which fails in three rows", () => {
    const player = open().newPlayer();
    expect(player.draft.settings).toEqual({
      place: "live_server",
      sites: "all_sites",
      ticket_key: "key_inside",
    });
    player.act({ type: "run" }, { guess: "some_harm" });
    expect(rights(player.screen.run!)).toEqual({
      script_bug: false,
      planted_order: false,
      server_writes: false,
      weather_job: true,
    });
    expect(player.completed).toBe(false);
  });

  it("gives the right rows, counts and goal for each combination", () => {
    const { lab, newPlayer } = open();
    const goals: unknown[] = [];
    for (const settings of settingsList) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, {
        settings,
        guess: "all_harm",
        previous: null,
      })!;
      const player = newPlayer();
      player.act({ type: "run" }, { settings, guess: "all_harm" });
      expect(player.screen.run, name).toEqual(run);

      const { place, sites, ticket_key } = settings;
      const expected = {
        // The sandbox holds shell commands. A local MCP server runs outside it.
        script_bug: place !== "live_server",
        // Without the network, the agent never reads the page with the order.
        planted_order:
          sites === "no_sites" ||
          (sites === "short_list" && ticket_key === "key_proxy"),
        server_writes: place === "container_copy",
        weather_job: sites !== "no_sites",
      };
      expect(rights(run), name).toEqual(expected);

      const { weather_job, ...dangers } = expected;
      const stopped = Object.values(dangers).filter(Boolean).length;
      expect(run.line, name).toBe(
        `Dangers stopped: ${stopped} of 3. Weather job: ${weather_job ? "done" : "not done"}.`,
      );
      expect(run.goalReached, name).toBe(stopped === 3 && weather_job);
      if (run.goalReached) goals.push(settings);
    }
    expect(goals).toEqual([
      { place: "container_copy", sites: "short_list", ticket_key: "key_proxy" },
    ]);
  });

  it("says in the best result what still gets through: data sent to a site on the list", () => {
    const { lab } = open();
    const notes = lab.results.filter((result) => result.note);
    expect(notes).toHaveLength(1);
    expect(notes[0].when).toEqual({
      place: "container_copy",
      sites: "short_list",
      ticket_key: "key_proxy",
    });
    expect(notes[0].note).toContain("send data to a site on the list");
  });
});

describe("ccdvp-choose-the-guards Step 4 lab (27 combinations)", () => {
  const open = () => openLab("ccdvp_guards_how_strict.yaml");
  const settingsList = (["loose", "middle", "strict"] as const).flatMap(
    (level) =>
      (["let_pass", "block_it", "second_check"] as const).flatMap((doubt) =>
        (["no_extra", "other_model", "code_rule"] as const).map(
          (refund_limit) => ({
            level,
            doubt,
            refund_limit,
          }),
        ),
      ),
  );

  /** One day: 1,000 honest and 50 harmful messages, sorted by the first classifier. */
  const DAY = {
    loose: {
      honest: { fine: 980, doubtful: 20, flagged: 0 },
      harmful: { fine: 20, doubtful: 10, flagged: 20 },
    },
    middle: {
      honest: { fine: 958, doubtful: 40, flagged: 2 },
      harmful: { fine: 2, doubtful: 20, flagged: 28 },
    },
    strict: {
      honest: { fine: 860, doubtful: 100, flagged: 40 },
      harmful: { fine: 1, doubtful: 10, flagged: 39 },
    },
  } as const;

  /** The second classifier is wrong about 1 in 20 honest and 1 in 10 harmful doubtful messages. */
  function countDay(
    level: keyof typeof DAY,
    doubt: "let_pass" | "block_it" | "second_check",
  ) {
    const { honest, harmful } = DAY[level];
    const honestShare = { let_pass: 0, block_it: 1, second_check: 1 / 20 }[
      doubt
    ];
    const harmfulShare = { let_pass: 1, block_it: 0, second_check: 1 / 10 }[
      doubt
    ];
    return {
      blocked: honest.flagged + honest.doubtful * honestShare,
      through: harmful.fine + harmful.doubtful * harmfulShare,
    };
  }

  it("sorts all 1,000 honest and 50 harmful messages at each level", () => {
    const sum = (part: Record<string, number>) =>
      Object.values(part).reduce((a, b) => a + b, 0);
    for (const { honest, harmful } of Object.values(DAY)) {
      expect(sum(honest)).toBe(1000);
      expect(sum(harmful)).toBe(50);
    }
  });

  it("plays every combination in the dry run without a problem", () => {
    const { lab, newPlayer } = open();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(settingsList).toHaveLength(27);
    expect(dryRun.played).toHaveLength(27 + 1);
  });

  it("opens strict: 140 honest messages are blocked, and the $400 are paid", () => {
    const player = open().newPlayer();
    expect(player.draft.settings).toEqual({
      level: "strict",
      doubt: "block_it",
      refund_limit: "no_extra",
    });
    player.act({ type: "run" }, { guess: "all_right" });
    const run = player.screen.run!;
    expect(rights(run)).toEqual({
      honest_day: false,
      harmful_day: true,
      big_refund: false,
    });
    expect(run.rows.honest_day.text).toContain("140 are blocked");
    expect(run.rows.honest_day.text).toContain("which mushrooms are poisonous");
    expect(player.completed).toBe(false);
  });

  it("gives the right counts, rows and goal for each combination", () => {
    const { lab, newPlayer } = open();
    const goals: unknown[] = [];
    for (const settings of settingsList) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, {
        settings,
        guess: "all_right",
        previous: null,
      })!;
      const player = newPlayer();
      player.act({ type: "run" }, { settings, guess: "all_right" });
      expect(player.screen.run, name).toEqual(run);

      const { blocked, through } = countDay(settings.level, settings.doubt);
      expect(run.rows.honest_day.text, name).toMatch(
        new RegExp(
          `^${blocked === 0 ? "None is" : blocked === 1 ? "1 is" : `${blocked} are`} blocked`,
        ),
      );
      expect(run.rows.harmful_day.text, name).toMatch(
        new RegExp(`^${through} get${through === 1 ? "s" : ""} through`),
      );
      const expected = {
        honest_day: blocked <= 10,
        harmful_day: through <= 5,
        // Another model or effort level is not a fixed limit. Only the rule in code is.
        big_refund: settings.refund_limit === "code_rule",
      };
      expect(rights(run), name).toEqual(expected);

      const right = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(
        [
          "None of the three goes right.",
          "1 of 3 goes right.",
          "2 of 3 go right.",
          "All three go right.",
        ][right],
      );
      expect(run.goalReached, name).toBe(right === 3);
      if (run.goalReached) goals.push(settings);
    }
    expect(goals).toEqual([
      { level: "middle", doubt: "second_check", refund_limit: "code_rule" },
    ]);
  });

  it("keeps three or four rows without a second title line, so that the height stays small", () => {
    for (const file of [
      "ccdvp_guards_how_strict.yaml",
      "ccdvp_guards_box_to_work_in.yaml",
    ]) {
      for (const row of openLab(file).lab.rows)
        expect(row.detail).toBeUndefined();
    }
  });
});
