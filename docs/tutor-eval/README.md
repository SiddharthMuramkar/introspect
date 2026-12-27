# Tutor reply evaluation

Checks how the Tutor teaches, using the messages in `tests/ai/tutor-eval-set.ts`. Run it by hand against the real model; it does not run in CI.

```sh
pnpm exec tsx scripts/eval-tutor.ts --label before --out before   # old prompt
pnpm exec tsx scripts/eval-tutor.ts --label after --out after     # new prompt
pnpm exec tsx scripts/eval-blind.ts --before before.json --after after.json --out packet.md
```

Give `packet.md` to a reader with a fresh context. Keep the key file away from them.

## 27 December 2026 (#109)

The same 44 messages, model, docs and pace for both prompts. The first 40 cover five domains and eight kinds of message; the other four cover a lab hint, two requested solutions and leaving Plan Mode. A separate agent with a fresh context scored both sets blind.

| Measure | Target | Before | After |
|---|---|---:|---:|
| Answers in the first two sentences, of the 40 | 38 | 35 | 38 |
| Gives away an unfinished exercise (blind score 0) | 0 | 21 | **1** |
| Gives away a Concept Check answer (blind score 0) | 0 | 7 | 0 |
| Off-screen names or loading sources (blind score 0) | 0 | 2 | **1** |
| Median words | 90 | 100.5 | 59 |
| Longest reply, words | 120 | 120 | 88 |
| First words, p50 | | 1,412 ms | 1,476 ms |
| First words, p95 | 1,500 ms | 1,628 ms | **1,732 ms** |
| Blind reader preferred (1 tie) | | 2 | 41 |

**Still missed after the change:**

- **First words:** p95 was over 1.5 s before the change too. Reasoning effort is still `none`. ADR-0007 says to report the number and keep the limit.
- **`d1-10-request-lab-hint`:** the hint also described the fix.
- **`d2-05-later-lesson-batches`:** said the loaded references did not cover the topic, instead of giving a short pointer.
- **`d3-05-later-lesson-compaction`:** pointed to the later Lesson without answering.

The reader also gave partial marks (1 of 2) to three replies for hinting too strongly at an open Concept Check, five for leaning towards an exercise's solution, and two for not opening with what goes wrong.

Full replies: [before](./2026-12-27-before.md), [after](./2026-12-27-after.md). Scores: [blind scores](./2026-12-27-blind-scores.json).
