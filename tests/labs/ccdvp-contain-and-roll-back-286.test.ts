import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { createLabPlayer } from "@/lib/content/qa/rpc-dry-run";
import {
  ConceptCheckAssetSchema,
  ScenarioWalkthroughAssetSchema,
  WidgetAssetSchema,
} from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import type { ChangeAFactLab } from "@/lib/labs/what-if-lab/change-a-fact/schema";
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
import type { LabAsset } from "./lab-samples";

/** Lesson `ccdvp-contain-and-roll-back` (#286): every combination of both labs, and the quiz facts. */

const ASSETS = path.resolve(
  process.cwd(),
  "content/courses/ccdv-p/assets/ccdvp-incidents",
);
const readYaml = (assetId: string): unknown =>
  parseYaml(fs.readFileSync(path.join(ASSETS, `${assetId}.yaml`), "utf8"));
const flip = (state: FactState): FactState =>
  state === "start" ? "other" : "start";

describe("Step 2, which move comes first: all 16 combinations", () => {
  const ASSET = WidgetAssetSchema.parse(
    readYaml("ccdvp_contain_first_move"),
  ) as LabAsset;
  const LAB = ASSET.lab as ChangeAFactLab;
  const FACT_IDS = ["calls", "release", "tool", "cause"] as const;
  type Facts = Record<(typeof FACT_IDS)[number], FactState>;
  const STATES: FactState[] = ["start", "other"];
  const COMBINATIONS: Facts[] = STATES.flatMap((calls) =>
    STATES.flatMap((release) =>
      STATES.flatMap((tool) =>
        STATES.map((cause) => ({ calls, release, tool, cause })),
      ),
    ),
  );

  /** The team's plan, in its order. It never asks for the cause. */
  function firstMove(facts: Facts): string {
    if (facts.calls === "other") return "other_model";
    if (facts.release === "start") return "go_back";
    if (facts.tool === "start") return "switch_off";
    return "staff";
  }
  const WHY: Record<string, RegExp> = {
    other_model: /^A busy model answers nobody/,
    go_back: /^The trouble began right after your release/,
    switch_off: /One tool is wrong/,
    staff: /too much is wrong/,
  };
  const ROUNDS = [
    { solve: "release", target: "switch_off" },
    { solve: "cause", target: "switch_off" },
    { solve: "tool", target: "staff" },
    { solve: "calls", target: "other_model" },
  ] as const;

  const play = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = {
      calls: "start",
      release: "start",
      tool: "start",
      cause: "start",
    };
    player.act({ type: "click_sentence", sentenceId: "release" });
    player.act({ type: "next" });
    for (const { solve, target } of ROUNDS.slice(0, round)) {
      facts[solve] = flip(facts[solve]);
      if (solve === "cause")
        player.act({ type: "pick_answer", answerId: target });
      else player.act({ type: "switch_fact", factId: solve, to: facts[solve] });
      if (player.screen.phase !== "free") player.act({ type: "next" });
    }
    return facts;
  }

  it("opens unsolved, and only the release sentence decides", () => {
    expect(play().completed).toBe(false);
    expect(play().screen.bestAnswerId).toBe("go_back");
    for (const { id } of LAB.sentences) {
      const player = play();
      player.act({ type: "click_sentence", sentenceId: id });
      expect(player.screen.solved, id).toBe(id === "release");
    }
  });

  it.each(ROUNDS.map((r, i) => [i + 1, r.solve, r.target] as const))(
    'round %i: only "%s" leads to %s',
    (number, solve, target) => {
      const round = LAB.rounds[number - 1];
      if (round.type === "trick") {
        expect(round.switches).toBe(solve);
        for (const answer of LAB.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: "pick_answer", answerId: answer.id });
          expect(player.screen.reply?.tone).toBe(
            answer.id === target ? "right" : "wrong",
          );
        }
        return;
      }
      expect(round.target).toBe(target);
      for (const factId of FACT_IDS) {
        const player = play();
        const facts = playTo(player, number - 1);
        facts[factId] = flip(facts[factId]);
        player.act({ type: "switch_fact", factId, to: facts[factId] });
        expect(player.screen.bestAnswerId, factId).toBe(firstMove(facts));
        expect(player.completed || player.screen.solved, factId).toBe(
          factId === solve,
        );
        // The reply names the letter of the move that is best now.
        const letter = "ABCD"[
          LAB.answers.findIndex((a) => a.id === firstMove(facts))
        ];
        expect(round.replies[factId], factId).toMatch(
          new RegExp(`\\b${letter}\\b`),
        );
        expect(player.screen.reply?.text, factId).toBe(round.replies[factId]);
      }
    },
  );

  it.each(
    COMBINATIONS.map(
      (facts) => [Object.values(facts).join(" "), facts] as const,
    ),
  )("calls, release, tool, cause: %s", (_name, wanted) => {
    const player = play();
    const facts = playTo(player, ROUNDS.length);
    expect(player.screen.phase).toBe("free");
    expect(player.completed).toBe(true);
    // Switch the cause first and last, so that the last reply belongs to the wanted facts.
    player.act({
      type: "switch_fact",
      factId: "cause",
      to: flip(wanted.cause),
    });
    for (const factId of ["calls", "release", "tool", "cause"] as const) {
      if (factId !== "cause" && facts[factId] === wanted[factId]) continue;
      player.act({ type: "switch_fact", factId, to: wanted[factId] });
    }
    const best = firstMove(wanted);
    expect(player.screen.bestAnswerId).toBe(best);
    expect(player.screen.reply?.text).toMatch(WHY[best]);
  });
});

describe("Step 3, four bad days: all 12 combinations", () => {
  const ASSET = WidgetAssetSchema.parse(readYaml("ccdvp_contain_rollback_lab"));
  if (
    ASSET.widget_kind !== "what_if_lab" ||
    ASSET.lab.form !== "guess_and_run"
  ) {
    throw new Error("ccdvp_contain_rollback_lab is not a guess_and_run lab");
  }
  const LAB = ASSET.lab;
  type Settings = {
    bring_back: "nothing" | "everything" | "changed_part";
    no_change: "older_prompts" | "move_on";
    open_again: "deploy_done" | "answers_right";
  };
  const COMBINATIONS: Settings[] = (
    ["nothing", "everything", "changed_part"] as const
  ).flatMap((bring_back) =>
    (["older_prompts", "move_on"] as const).flatMap((no_change) =>
      (["deploy_done", "answers_right"] as const).map((open_again) => ({
        bring_back,
        no_change,
        open_again,
      })),
    ),
  );
  const LINES = [
    "None of the four incidents ends well.",
    "One of the four incidents ends well.",
    "Two of the four incidents end well.",
    "Three of the four incidents end well.",
    "All four incidents end well.",
  ];
  const openLab = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      GuessAndRunScreen,
      GuessAndRunDraft,
      GuessAndRunAction
    >;
  function run(settings: Settings) {
    const player = openLab();
    player.act({ type: "run" }, { settings, guess: "two_or_three" });
    return { shown: player.screen.run!, completed: player.completed };
  }

  it("passes the dry run of all combinations and the reset", () => {
    const result = guessAndRunForm.dryRun(LAB, () => openLab());
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(COMBINATIONS.length + 1);
  });

  it.each(COMBINATIONS)("$bring_back, $no_change, $open_again", (settings) => {
    const { shown, completed } = run(settings);
    const own = settings.bring_back === "changed_part";
    const right = {
      island_fares: own,
      ticket_search: own,
      same_id: settings.no_change === "move_on",
      open_doors: settings.open_again === "answers_right",
    };
    expect(
      Object.fromEntries(
        Object.entries(shown.rows).map(([id, row]) => [id, row.right]),
      ),
    ).toEqual(right);
    const count = Object.values(right).filter(Boolean).length;
    expect(shown.line).toBe(LINES[count]);
    expect(shown.goalReached).toBe(count === 4);
    expect(completed).toBe(count === 4);
    // "Just one is left" only when it's true.
    expect(shown.why.startsWith("Just one is left")).toBe(count === 3);
    expect(/404/.test(shown.rows.ticket_search.text)).toBe(
      settings.bring_back === "everything",
    );
  });

  it("opens on a tempting choice in each control, and all four incidents end badly", () => {
    const player = openLab();
    const opening: Settings = {
      bring_back: "everything",
      no_change: "older_prompts",
      open_again: "deploy_done",
    };
    expect(player.draft).toEqual({ settings: opening, guess: null });
    expect(run(opening).shown.line).toBe(LINES[0]);
  });

  it("matches one faulty server of four with 3 wrong test answers of 12", () => {
    const row = LAB.rows.find(({ id }) => id === "open_doors")!;
    expect(row.detail).toContain("four servers");
    expect(
      run({ ...COMBINATIONS[0], open_again: "answers_right" }).shown.rows
        .open_doors.text,
    ).toMatch(/^3 of 12 test answers are wrong: one server/);
    expect(3 / 12).toBe(1 / 4);
  });
});

describe("Step 4 and the quiz", () => {
  it("has three decisions, each with one good text, and reaches the end on every path", () => {
    const walk = ScenarioWalkthroughAssetSchema.parse(
      readYaml("ccdvp_contain_updates"),
    );
    expect(walk.stages).toHaveLength(3);
    walk.stages.forEach((stage, i) => {
      expect(stage.choices).toHaveLength(3);
      expect(stage.choices.filter((c) => c.risk_level === "low")).toHaveLength(
        1,
      );
      for (const choice of stage.choices) {
        expect(choice.next_stage_id ?? null).toBe(
          walk.stages[i + 1]?.stage_id ?? null,
        );
      }
    });
    const goodPlaces = walk.stages.map((s) =>
      s.choices.findIndex((c) => c.risk_level === "low"),
    );
    expect(new Set(goodPlaces).size).toBeGreaterThan(1);
  });

  /** What each pair turns around: the move that is right in the twin is a wrong option in the quiz. */
  it.each([
    [
      "ccdvp_contain_quiz_1",
      /say that the delivery day is still open/,
      /to your second model/,
    ],
    ["ccdvp_contain_quiz_2", /to your second model/, /Bring back the prompt/],
    [
      "ccdvp_contain_quiz_3",
      /From 7:30|right days again/,
      /until our next message/i,
    ],
  ] as const)(
    "%s and its twin have different right answers",
    (quizId, quizRight, twinRight) => {
      const quiz = ConceptCheckAssetSchema.parse(readYaml(quizId));
      const twin = ConceptCheckAssetSchema.parse(readYaml(`${quizId}_twin`));
      expect(twin.twin_of_asset_id).toBe(quizId);
      const labels = (check: typeof quiz, right: boolean) =>
        check.options
          .filter(
            (o) =>
              check.server_only.correct_option_ids.includes(o.option_id) ===
              right,
          )
          .map((o) => o.label);
      for (const label of labels(quiz, true)) expect(label).toMatch(quizRight);
      for (const label of labels(twin, true)) expect(label).toMatch(twinRight);
      expect(labels(quiz, false).some((label) => twinRight.test(label))).toBe(
        true,
      );
    },
  );

  it("counts four times as many corrections in the quick check", () => {
    const check = ConceptCheckAssetSchema.parse(
      readYaml("ccdvp_contain_impact"),
    );
    const [, before, after] =
      /fixed by staff\s+(\d+) an hour\s+(\d+) an hour/.exec(
        check.code_snippet!,
      )!;
    expect(Number(after) / Number(before)).toBe(4);
  });
});
