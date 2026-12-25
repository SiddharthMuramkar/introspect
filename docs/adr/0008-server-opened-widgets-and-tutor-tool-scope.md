# Server-Opened Authored Widgets and Scoped Tutor Tooling in Lessons

Amends [ADR-0001](./0001-a2ui-typed-tools-and-exam-boundary.md) for **Lesson** mode (see [Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56)). Server code opens each **Teaching beat**'s authored **Interactive Widget** automatically when the **Teaching beat** opens—with zero model calls—so the **Stage** is visible immediately rather than hidden until the **Tutor** acts. The **Tutor** no longer opens authored widgets or moves the learner between **Teaching beats**; it builds a widget only when the learner asks for one.

- **Normal Lesson turns:** The **Tutor** can call only `search_docs` and `patch_widget` (to highlight something in the open widget). `open_lesson_widget` and `advance_beat` are removed from normal **Lesson** turns; the learner navigates forward and back between **Teaching beats** directly.
- **"Show me another way" / explicit widget requests:** When the learner presses "Show me another way" or asks for a different visual (such as "draw this for me"), the **Tutor** runs at `reasoning_effort: "low"` ([ADR-0007](./0007-turn-scoped-tutor-reasoning-effort.md)) and builds an alternate **Interactive Widget** using the existing server-compiled, `RendererState.commit`-validated typed widget tools. The alternate widget renders below the **Teaching beat**'s authored widget rather than replacing it, without relying on brittle wording heuristics to refuse requests.
- **Never overwrite learner work:** Opening an **Interactive Widget** that is already open is a no-op, preserving the learner's edits and notes across reloads, **Teaching beat** revisits, and **Tutor** turns.

## Considered Options

- **Tutor opens authored widgets via `open_lesson_widget` and controls pacing via `advance_beat` (v1 [ADR-0001](./0001-a2ui-typed-tools-and-exam-boundary.md)):** We shipped this in v1 and dropped it because all 152 **Teaching beats** had authored widgets (78 total) that stayed hidden behind an empty screen until the model decided to open one, reopening an open widget erased learner edits, and phrasing heuristics rejected valid requests such as "open the config inspector again".
- **Allow free-form LLM-generated A2UI Express or HTML widgets for "Show me another way":** Still rejected for the reasons in [ADR-0001](./0001-a2ui-typed-tools-and-exam-boundary.md); server-compiled typed tools preserve schema validation, accessibility, and server-owned answer keys.

## Consequences

- Opening a **Lesson** or moving to another **Teaching beat** shows the learner explanation, one authored **Interactive Widget**, one clear instruction, and the authored **Tutor** opener with zero LithosAI requests. A **Concept Check** counts as a **Teaching beat**'s single widget and appears in one **Teaching beat** only; other authored widgets may carry over to the next **Teaching beat** with a new instruction.
- Because authored widgets and **Lesson** navigation require no model calls, **Lesson** text, **Interactive Widgets**, and the **Lesson Quiz** continue working during a **Tutor** outage or after quota exhaustion.
- Server-only `ConceptCheck` answer keys, `RendererState.commit` validation of typed tools, **Debrief**/**Drill** remedial widget tools, and the no-A2UI / no-**Tutor** boundary for active **Topic Tests** and **Mock Exams** remain unchanged from [ADR-0001](./0001-a2ui-typed-tools-and-exam-boundary.md).
