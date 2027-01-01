import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { runWidgetAssetQaDryRun } from "@/lib/content/qa/rpc-dry-run";
import {
  WidgetAssetSchema,
  type WidgetAssetDocument,
} from "@/lib/content/schemas";
import {
  conditionHolds,
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabValues,
} from "@/lib/labs/shared/settings";
import { evaluateRun } from "@/lib/labs/what-if-lab/guess-and-run/evaluate";
import type { GuessAndRunLab } from "@/lib/labs/what-if-lab/guess-and-run/schema";

/** Ticket #268, Lesson "Find the step that went wrong first": all 12 lab combinations and the twins. */

const ASSET_DIR = path.resolve(
  process.cwd(),
  "content/courses/ccar-p/assets/ccarp-fix-a-live-app",
);

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), "utf8")),
  );
}

function readLab(assetId: string): GuessAndRunLab {
  const asset = readAsset(assetId);
  if (
    asset.widget_kind !== "what_if_lab" ||
    asset.lab.form !== "guess_and_run"
  ) {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return asset.lab;
}

function readCheck(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== "concept_check")
    throw new Error(`${assetId} is not a concept_check`);
  return asset;
}

function rightLabel(assetId: string): string {
  const { options, server_only } = readCheck(assetId);
  expect(server_only.correct_option_ids).toHaveLength(1);
  return options.find((o) => o.option_id === server_only.correct_option_ids[0])!
    .label;
}

describe("ccarp_cause_s3_mismatch_lab", () => {
  const lab = readLab("ccarp_cause_s3_mismatch_lab");
  const CASES = ["night_train", "three_countries", "folding_bike"] as const;
  const LIMIT = 40;

  function runWith(settings: ReturnType<typeof startSettings>) {
    const run = evaluateRun(lab, { settings, guess: null, previous: null });
    if (!run) throw new Error("The lab refused these settings");
    return run;
  }

  const runs = listCombinations(variableDomains(lab.controls)).map((values) => {
    const run = runWith(settingsForValues(lab.controls, values));
    const passed = CASES.filter((id) => run.rows[id].right).length;
    return { values, run, passed };
  });

  const find = (page: string, effort: string, model: string) =>
    runs.find(
      (r) =>
        r.values.page === page &&
        r.values.effort === effort &&
        r.values.model === model,
    )!;

  it("has 12 combinations, each with one outcome per row and one result", () => {
    expect(runs).toHaveLength(12);
    for (const { values, run } of runs) {
      for (const row of lab.rows) {
        expect(
          row.outcomes.filter((o) => conditionHolds(o.when, values)),
        ).toHaveLength(1);
      }
      const withRows: LabValues = {
        ...values,
        ...Object.fromEntries(
          Object.entries(run.rows).map(([id, row]) => [id, String(row.right)]),
        ),
      };
      expect(
        lab.results.filter((r) => conditionHolds(r.when, withRows)),
      ).toHaveLength(1);
    }
  });

  it("starts with the missing page, low effort and Haiku, where all three cases fail", () => {
    const settings = startSettings(lab.controls);
    const start = runWith(settings);
    expect(start.line).toBe(find("missing", "low", "haiku").run.line);
    expect(CASES.map((id) => start.rows[id].right)).toEqual([
      false,
      false,
      false,
    ]);
    expect(start.goalReached).toBe(false);
  });

  it("never passes case 1 without its page and always passes it with the page", () => {
    for (const { values, run } of runs) {
      expect(run.rows.night_train.right, JSON.stringify(values)).toBe(
        values.page === "arrives",
      );
    }
  });

  it("passes case 2 with high effort on Sonnet or on Opus, and case 3 only on Opus", () => {
    for (const { values, run } of runs) {
      expect(run.rows.three_countries.right, JSON.stringify(values)).toBe(
        values.model === "opus" ||
          (values.model === "sonnet" && values.effort === "high"),
      );
      expect(run.rows.folding_bike.right, JSON.stringify(values)).toBe(
        values.model === "opus",
      );
    }
  });

  it("is solved only by the repaired search with low effort on Opus", () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      { page: "arrives", effort: "low", model: "opus" },
    ]);
  });

  it("shows costs that follow from the prices, and marks them against the limit", () => {
    // Dollars per million tokens on January 1, 2027, and the example tokens of one answer.
    const prices = {
      haiku: [0.1, 0.5],
      sonnet: [2, 10],
      opus: [4, 20],
    } as const;
    const outputTokens = { low: 500, high: 2_500 } as const;
    for (const { values, run } of runs) {
      const [input, output] = prices[values.model as keyof typeof prices];
      const tokens = outputTokens[values.effort as keyof typeof outputTokens];
      const dollars = Math.round(
        (1_000 * (5_000 * input + tokens * output)) / 1_000_000,
      );
      expect(run.rows.cost.text, JSON.stringify(values)).toMatch(
        new RegExp(`^About \\$${dollars}\\b`),
      );
      expect(run.line, JSON.stringify(values)).toMatch(
        new RegExp(`for about \\$${dollars}\\.$`),
      );
      expect(run.rows.cost.right, JSON.stringify(values)).toBe(
        dollars <= LIMIT,
      );
    }
    expect(lab.goal).toContain(`$${LIMIT}`);
  });

  it("counts the passed cases correctly in each result line", () => {
    for (const { values, run, passed } of runs) {
      expect(run.line, JSON.stringify(values)).toMatch(
        new RegExp(
          `^${passed} of 3 cases ${passed === 1 ? "passes" : "pass"},`,
        ),
      );
      expect(run.goalReached).toBe(passed === 3 && run.rows.cost.right);
    }
  });

  it("marks model answers as example replies", () => {
    for (const row of lab.rows.filter((r) => r.id !== "cost")) {
      expect(row.title).toMatch(/^Example reply \d: /);
    }
  });
});

describe("the other widgets of ccarp-find-the-real-cause", () => {
  it("has four traces with three choices each, and one low-risk choice per trace", () => {
    const asset = readAsset("ccarp_cause_s2_match_the_fix");
    if (asset.widget_kind !== "scenario_walkthrough")
      throw new Error("not a scenario_walkthrough");
    expect(asset.stages).toHaveLength(4);
    const places = asset.stages.map((stage) => {
      expect(stage.choices).toHaveLength(3);
      expect(stage.prompt_markdown).toContain("Example reply:");
      const low = stage.choices.filter((c) => c.risk_level === "low");
      expect(low).toHaveLength(1);
      return low[0].label.split(":")[0];
    });
    expect(places).toEqual([
      "The prompt",
      "The search",
      "The tool",
      "The answer",
    ]);
  });

  it("flips the right answer in every twin to a tempting wrong answer of its quiz", () => {
    const pairs = [
      ["ccarp_cause_quiz_1", /main agent/, /helper wrote/],
      ["ccarp_cause_quiz_2", /^Repair the search/, /word for word/],
      [
        "ccarp_cause_quiz_3",
        /Sonnet 5\.6 with the same prompt/,
        /same model with more effort/,
      ],
    ] as const;
    for (const [quizId, quizRight, twinRight] of pairs) {
      const twinId = `${quizId}_twin`;
      expect(readCheck(twinId).twin_of_asset_id).toBe(quizId);
      expect(rightLabel(quizId)).toMatch(quizRight);
      expect(rightLabel(twinId)).toMatch(twinRight);
      for (const [id, tempting] of [
        [quizId, twinRight],
        [twinId, quizRight],
      ] as const) {
        const { options, server_only } = readCheck(id);
        const wrong = options.filter(
          (o) => !server_only.correct_option_ids.includes(o.option_id),
        );
        expect(
          wrong.some((o) => tempting.test(o.label)),
          id,
        ).toBe(true);
      }
    }
  });

  it("passes the asset checks for all ten assets", () => {
    const files = fs
      .readdirSync(ASSET_DIR)
      .filter((f) => f.startsWith("ccarp_cause_"));
    expect(files).toHaveLength(10);
    for (const file of files) {
      const result = runWidgetAssetQaDryRun(
        readAsset(path.basename(file, ".yaml")),
      );
      expect(result.errors, file).toEqual([]);
      expect(result.ok, file).toBe(true);
    }
  });
});
