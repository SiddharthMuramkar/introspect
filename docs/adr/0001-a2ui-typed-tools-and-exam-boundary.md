# Typed Tutor Tools for A2UI Compilation and No-A2UI Assessment Boundary

> **Amended in v2 by [ADR-0008](./0008-server-opened-widgets-and-tutor-tool-scope.md) ([Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56)):** Replaced v1's **Lesson** mode rule where the **Tutor** opened authored **Interactive Widgets** via `open_lesson_widget` and moved learners via `advance_beat` (leaving the **Stage** hidden until the **Tutor** opened a widget). Server code now opens each **Teaching beat**'s authored widget immediately when the **Teaching beat** opens; normal **Lesson** turns expose only `search_docs`, `patch_widget`, and the internal `show_another_way` handoff tool (filtered from learner SSE, with zero regex heuristics), and the **Tutor** builds a widget only when the learner asks for one. Typed server-compiled tools, server-only `ConceptCheck` answer keys, **Debrief**/**Drill** tools, and the no-A2UI / no-**Tutor** assessment boundary remain in effect.

> **Amended by [Three Lessons where the widget teaches, #138](https://github.com/SiddharthMuramkar/introspect/issues/138):** Two kinds join the five that a **Lesson** can show: **Request Lab** (`request_lab`) and **What-if Lab** (`what_if_lab`). They are typed and compiled on the server like the others, and never used in **Topic Tests** or **Mock Exams**. Every result is a row in a table that the author writes, so no model runs while the learner waits. The table stays on the server, and the client gets only what is on screen. No **Tutor** tool opens or builds a lab, and "Show me another way" picks one of the five older kinds.

Every **Interactive Widget** emitted by the **Tutor** is constructed exclusively through server-compiled typed tools that `RendererState.commit`-validate A2UI `v1.0` messages before streaming, with zero LLM-emitted A2UI Express or raw A2UI JSON syntax:

- **Lesson mode (amended by [ADR-0008](./0008-server-opened-widgets-and-tutor-tool-scope.md)):** In v1, the **Tutor** held 7 widget tools (`open_lesson_widget`, `open_config_inspector`, `open_architecture_diagram`, `open_simulation_lab`, `open_scenario_walkthrough`, `open_concept_check`, and `patch_widget`) plus `search_docs` and `advance_beat`. In v2, server code opens each **Teaching beat**'s authored widget when the **Teaching beat** opens; normal **Lesson** turns expose only `search_docs`, `patch_widget`, and the internal `show_another_way` handoff tool (filtered from learner SSE), and the typed widget-building tools run only when the learner asks for another widget ("Show me another way" or an explicit request).
- **Debrief / Drill mode:** the 4 remedial Drill widget tools (`open_concept_check`, `open_config_inspector`, `open_architecture_diagram`, and `patch_widget`), plus `search_docs` and attempt-scoped read-only strategy tools (`load_attempt_item`, `load_scenario_misses`). `DebriefSummary` is deterministically compiled server-side from the submitted attempt's graded results rather than emitted by an LLM tool.

Separately, active **Topic Tests** and **Mock Exams** run on a plain deterministic Next.js exam runner with no A2UI runtime and no **Tutor** endpoint reachable until submission unlocks the **Debrief**.

## Considered Options

- **LLM-generated A2UI Express (`<a2ui>`):** Saves output tokens (~63–67% vs. raw JSON), but introduces grammar/truncation failures on `DeepSeek-V4.1-Flash-1214`, exposes Python-vs-TypeScript Express parser conformance gaps, and weakens **Lesson** schema guarantees.
- **Reusing A2UI widgets (`ScenarioWalkthrough`, `ConceptCheck`) for active Topic Tests and Mock Exams:** Unifies rendering, but widens the client-tampering and hydration-failure surface during timed unassisted assessments and couples exam execution to the **Tutor** streaming stack.

## Consequences

- Server code owns every A2UI `v1.0` envelope, strict `RendererState.commit` validation, UAX #31 identifier, `ConceptCheck` answer key, `DebriefSummary` metric, and server-resolved citation URL, keeping client widgets presentation-only and guaranteeing TypeScript/Python parity during the stack benchmark.
- **Topic Tests** and **Mock Exams** enforce the unassisted assessment invariant at the API and runtime boundary; A2UI activates only in **Lessons** and post-submission **Debriefs**.
- Ad-hoc free-form A2UI Express layouts remain deferred past v1 unless typed **Interactive Widgets** prove too rigid.

## Amended by [ADR-0010](./0010-four-exam-architecture.md) (2026-12-30, [#200](https://github.com/SiddharthMuramkar/introspect/issues/200) / [#202](https://github.com/SiddharthMuramkar/introspect/issues/202))

- Register the Scenario-miss **Debrief** strategy tool (`load_scenario_misses`) only when the attempt's **Mock Exam** has **Scenarios**; omit it for flat **Mock Exams**.
- Permit **Multiple-Response Questions** in graded assessments where the **Exam** contract allows them (still with no A2UI and no **Tutor** during active attempts).
