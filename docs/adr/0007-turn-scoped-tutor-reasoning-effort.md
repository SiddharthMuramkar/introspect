# Turn-Scoped Tutor Reasoning Effort and Time-to-First-Word Gate

> **The tier part is replaced by [ADR-0009](./0009-tutor-tier-and-effort-by-turn-kind.md) ([#157](https://github.com/SiddharthMuramkar/introspect/issues/157)):** "Show me another way", **Debrief** and **Drill** turns can use **LithosAI Ultra**. The efforts are the same, and still no turn uses `"max"`. The 1.5 s limit for first words stays and counts for Lesson chat only.

Replaces the locked `reasoning_effort: "max"` policy in [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md) (see [Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56)). **Tutor** inference stays on `deepseek-ai/DeepSeek-V4.1-Flash` (**LithosAI Base** tier) with `tool_choice: "auto"` and no learner-facing model or effort switch, but `reasoning_effort` is now selected from a single server-side policy table keyed by turn kind:

- **Lesson chat turns:** `reasoning_effort: "none"`.
- **"Show me another way" widget-building turns, Debriefs, and Drills:** `reasoning_effort: "low"`.
- **Forbidden:** No turn uses `reasoning_effort: "max"`.

Start on the **LithosAI Base** tier; a faster tier may replace Base only after a benchmark proves zero unanswered turns. Every **Tutor** turn records both time to first visible word and total time to the end of the reply, and release checks fail when p95 time to first visible word exceeds **1.5 s**.

## Considered Options

- **Keep locked `reasoning_effort: "max"` for every turn (v1 [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md)):** We shipped this in v1 and dropped it because Production replies took 8.7 s at the median and 22 s at p95, making the **Tutor** feel unresponsive during a **Lesson**, while Production did not record time to first word to catch the regression. In the 23 December benchmark (`#18`), `DeepSeek-V4.1-Flash` Base with `reasoning_effort: "none"` delivered its first visible words within 0.8 s at p95 and answered 40 of 40 turns.
- **Switch immediately to the LithosAI `-fast` tier:** Lowers raw latency further, but left 4 of 40 turns unanswered in `#18`; gated behind a zero-unanswered-turn benchmark before adoption.
- **Expose a learner-facing speed or reasoning-effort switch:** Pushes an engineering trade-off onto learners and creates untestable runtime combinations; kept strictly server-side by turn kind.

## Consequences

- One server-side mapping table defines the effort for every turn kind (`none` for **Lesson** learner messages; `low` for "Show me another way", **Debriefs**, and **Drills**), and outbound request transformation enforces the mapped value and never emits `"max"`.
- Time to first visible word and total reply time are persisted per **Tutor** turn; if a release check exceeds 1.5 s p95 to first visible word (restoring `#11`'s limit), report the numbers—do not raise reasoning effort and do not drop the limit.
- The rest of [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md) remains in effect: TypeScript Next.js + Vercel AI SDK v7 stack, direct `OpenAICompatibleChatLanguageModel` instantiation, `tool_choice: "auto"`, and explicit retryable errors (no silent downgrade) during outages or quota exhaustion while **Lesson** text, **Interactive Widgets**, the **Lesson Quiz**, **Topic Tests**, **Mock Exams**, and results keep working.
