# Typed Tutor Tools for A2UI Compilation and No-A2UI Assessment Boundary

In v1, the **Tutor** emits **Interactive Widgets** exclusively through server-compiled typed tools that construct and `RendererState.commit`-validate A2UI `v1.0` messages before streaming, with zero LLM-emitted A2UI Express or raw A2UI JSON syntax:

- **Lesson mode:** 7 server-compiled typed widget tools (`open_lesson_widget`, `open_config_inspector`, `open_architecture_diagram`, `open_simulation_lab`, `open_scenario_walkthrough`, `open_concept_check`, and `patch_widget`), plus `search_docs` and `advance_beat`.
- **Debrief / Drill mode:** the 4 remedial Drill widget tools (`open_concept_check`, `open_config_inspector`, `open_architecture_diagram`, and `patch_widget`), plus `search_docs` and attempt-scoped read-only strategy tools (`load_attempt_item`, `load_scenario_misses`). `DebriefSummary` is deterministically compiled server-side from the submitted attempt's graded results rather than emitted by an LLM tool.

Separately, active **Topic Tests** and **Mock Exams** run on a plain deterministic Next.js exam runner with no A2UI runtime and no **Tutor** endpoint reachable until submission unlocks the **Debrief**.

## Considered Options

- **LLM-generated A2UI Express (`<a2ui>`):** Saves output tokens (~63–67% vs. raw JSON), but introduces grammar/truncation failures on `DeepSeek-V4.1-Flash-1214`, exposes Python-vs-TypeScript Express parser conformance gaps, and weakens **Lesson** schema guarantees.
- **Reusing A2UI widgets (`ScenarioWalkthrough`, `ConceptCheck`) for active Topic Tests and Mock Exams:** Unifies rendering, but widens the client-tampering and hydration-failure surface during timed unassisted assessments and couples exam execution to the **Tutor** streaming stack.

## Consequences

- Server code owns every A2UI `v1.0` envelope, strict `RendererState.commit` validation, UAX #31 identifier, `ConceptCheck` answer key, `DebriefSummary` metric, and server-resolved citation URL, keeping client widgets presentation-only and guaranteeing TypeScript/Python parity during the stack benchmark.
- **Topic Tests** and **Mock Exams** enforce the unassisted assessment invariant at the API and runtime boundary; A2UI activates only in **Lessons** and post-submission **Debriefs**.
- Ad-hoc free-form A2UI Express layouts remain deferred past v1 unless typed **Interactive Widgets** prove too rigid.
