import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  createLabPlayer,
  runWidgetAssetQaDryRun,
} from "@/lib/content/qa/rpc-dry-run";
import { LessonSchema, WidgetAssetSchema } from "@/lib/content/schemas";
import type { LabPlayer } from "@/lib/labs/shared/form";
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from "@/lib/labs/what-if-lab/guess-and-run/types";
import type { LabAsset } from "./lab-samples";

/**
 * #270: "Roll out and lock a Claude Code setup across teams". Runs all 12 combinations of the lab
 * in Step 3 (guess and run).
 */

type RunPlayer = LabPlayer<
  GuessAndRunScreen,
  GuessAndRunDraft,
  GuessAndRunAction
>;

const COURSE_DIR = path.resolve(process.cwd(), "content/courses/ccar-p");

function readYaml(relPath: string): unknown {
  return parseYaml(fs.readFileSync(path.join(COURSE_DIR, relPath), "utf8"));
}

function readAsset(assetId: string) {
  return WidgetAssetSchema.parse(
    readYaml(`assets/ccarp-claude-code-for-teams/${assetId}.yaml`),
  );
}

const readLesson = () =>
  LessonSchema.parse(
    readYaml(
      "lessons/ccarp-claude-code-for-teams/ccarp-package-and-lock-claude-code.yaml",
    ),
  );
const openLockLab = () =>
  createLabPlayer(
    readAsset("ccarp_team_rollout_lock_lab") as LabAsset,
  ) as unknown as RunPlayer;

describe("ccarp-package-and-lock-claude-code (#270)", () => {
  it("each of its ten widgets passes the QA dry run", () => {
    const lesson = readLesson();
    const steps = lesson.widget_asset_ids ?? [];
    const quizzes = lesson.quiz_asset_ids ?? [];
    expect([steps.length, quizzes.length]).toEqual([4, 3]);
    for (const assetId of [
      ...steps,
      ...quizzes,
      ...quizzes.map((id) => `${id}_twin`),
    ]) {
      const dryRun = runWidgetAssetQaDryRun(readAsset(assetId), "ccarp-d7");
      expect(dryRun.errors, assetId).toEqual([]);
      expect(dryRun.ok, assetId).toBe(true);
    }
  });

  it("Step 3: all 12 combinations, each row depends on one setting, and one of them reaches the goal", () => {
    const lines: Record<string, number> = {};
    const whys = new Set<string>();
    let played = 0;
    for (const add_plugin of [false, true]) {
      for (const block_bypass of [false, true]) {
        for (const other_rules of [
          "rules_count",
          "rules_dropped",
          "rules_dropped_test",
        ]) {
          const label = JSON.stringify({
            add_plugin,
            block_bypass,
            other_rules,
          });
          const player = openLockLab();
          expect(player.screen.run).toBeNull();
          expect(player.draft.settings).toEqual({
            extra_keys: { add_plugin: false, block_bypass: false },
            other_rules: "rules_count",
          });
          player.act(
            { type: "run" },
            {
              settings: {
                extra_keys: { add_plugin, block_bypass },
                other_rules,
              },
              guess: "guess_four",
            },
          );
          const run = player.screen.run!;
          const right = [
            add_plugin,
            block_bypass,
            other_rules !== "rules_count",
            other_rules !== "rules_dropped",
          ];
          expect(
            [
              run.rows.plugin_arrives.right,
              run.rows.mode_blocked.right,
              run.rows.own_rules_closed.right,
              run.rows.tests_run.right,
            ],
            label,
          ).toEqual(right);
          const count = right.filter(Boolean).length;
          expect(run.line, label).toBe(
            count === 4
              ? "All four work."
              : `${count} of 4 ${count === 1 ? "works" : "work"}.`,
          );
          expect(run.goalReached, label).toBe(count === 4);
          expect(player.completed, label).toBe(count === 4);
          lines[run.line] = (lines[run.line] ?? 0) + 1;
          whys.add(run.why);
          played += 1;
        }
      }
    }
    expect(played).toBe(12);
    expect(whys.size).toBe(12);
    expect(lines).toEqual({
      "1 of 4 works.": 2,
      "2 of 4 work.": 5,
      "3 of 4 work.": 4,
      "All four work.": 1,
    });
  });

  it("pins exactly the sources of the facts that name a Step, and each fact is one sentence", () => {
    const lesson = readLesson();
    expect(lesson.checked_facts).toHaveLength(3);
    for (const fact of lesson.checked_facts ?? []) {
      expect(fact.fact, fact.id).not.toMatch(/[.!?]\s+\S/);
    }
    for (const beat of lesson.teaching_beats) {
      const sources = (lesson.checked_facts ?? [])
        .filter((fact) => fact.steps.includes(beat.beat_id))
        .flatMap((fact) => fact.sources);
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(
        [...new Set(sources)].sort(),
      );
    }
  });

  it('uses each exam word in its own Step, and keeps "Try it" to 30 words', () => {
    const lesson = readLesson();
    const { entries } = readYaml("exam-words.yaml") as {
      entries: Array<{ word: string; lesson_id: string; step_number: number }>;
    };
    const own = entries.filter((e) => e.lesson_id === lesson.lesson_id);
    expect(own.map((e) => e.word)).toEqual([
      "managed settings",
      "marketplace",
      "release channel",
    ]);
    for (const { word, step_number } of own) {
      const { explain } = lesson.teaching_beats[step_number - 1].learner!;
      expect(explain.toLowerCase(), `Step ${step_number}`).toContain(word);
    }
    for (const beat of lesson.teaching_beats) {
      expect(
        beat.learner!.try_it.split(/\s+/).length,
        beat.beat_id,
      ).toBeLessThanOrEqual(30);
    }
  });

  it("teaches both guide differences in their Steps", () => {
    const lesson = readLesson();
    expect(lesson.teaching_beats[1].learner!.explain).toContain(
      "commands are the older format",
    );
    expect(lesson.teaching_beats[2].learner!.explain).toContain(
      "a developer with admin rights on the computer can edit the file",
    );
  });
});
