# Architect Foundations (`ccar-f`, CCAR-F v1.2) — 30 Task Statements Coverage Map

> **Security & Privacy Contract:** This document is Architect Foundations' (`ccar-f`) coverage map and is safe for the public repository (`docs/exam-objectives-map.md`). For all graded assessments stored in the private `introspect-content` repository, it records **test/exam IDs and item IDs only** — never question wording, scenarios, options, answer keys, rationales, or private tested facts. Each new **Exam** (`ccdv-f`, `ccar-p`, `ccdv-p`) keeps its own separate ID-only coverage map.

## Architect Foundations Snapshot & Inventory

- **Exam:** Claude Certified Architect – Foundations (`ccar-f`, blueprint `CCAR-F v1.2`). This snapshot covers Architect Foundations only; each new **Exam** keeps its own separate ID-only coverage map.
- **Syllabus:** `ccar-f-v1.2` — Claude Certified Architect – Foundations (CCAR-F v1.2) (`content/syllabus.yaml`)
- **Public content branch:** `spec4-139` (release `ccar-f-v1.2-rc1`, Spec 4 `#139` final content)
- **Private graded content revision:** `db719ae6` (`origin/feat/introspect-v2-content-rc`, read-only)
- **Course inventory:** **5 Exam Domains**, **30 Task Statements** (including v1.2 additions `3.1`, `3.6`, `5.1`), **19 Topics**, **38 Lessons**, **152 Teaching beats** (_Learner label_: Step), **237 Widget Assets** (121 beat-mounted widgets + 2 Tutor on-demand `simulation_lab` assets + 114 ungraded Lesson Quiz `concept_check` assets)
- **Active graded assessment inventory:** **162 Topic Test items** across **22 Topic Tests** + **240 Mock Exam items** across **4 Mock Exams** (**402 active graded items total**, `0` retired)

### Domain Weight Alignment (Mock Exams vs. Exam Guide v1.2)

| Domain | Title | Exam Weight | Task Statements | Lessons | Active Topic Test Primary Items | Active Mock Exam Primary Items | Mock Share |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `d1` | Agentic Architecture & Orchestration | 27% | 7 | 10 | 38 | 64 | 26.7% |
| `d2` | Tool Design & MCP Integration | 18% | 5 | 6 | 28 | 44 | 18.3% |
| `d3` | Claude Code Configuration & Workflows | 20% | 6 | 9 | 38 | 48 | 20.0% |
| `d4` | Prompt Engineering & Structured Output | 20% | 6 | 7 | 34 | 48 | 20.0% |
| `d5` | Context Management & Reliability | 15% | 6 | 6 | 24 | 36 | 15.0% |
| **Total** | **All 5 Exam Domains** | **100%** | **30** | **38** | **162** | **240** | **100.0%** |

## 30-Task-Statement Coverage Summary

**Legend:**
- **Beats:** Teaching beats (_Learner label_: Step) whose beat-mounted Interactive Widget (`teaching_beats[].asset_ids`) is tagged with that Task Statement.
- **Beat Widgets (Hands-on):** Unique beat-mounted Interactive Widgets tagged with that Task Statement, plus count of hands-on lab/inspector kinds (`what_if_lab`, `request_lab`, `simulation_lab`, `config_inspector`) in parentheses. Tutor on-demand `another_way_simulators` assets are noted with `+N sim` where applicable.
- **Quizzes:** Ungraded Lesson Quiz `concept_check` assets (`quiz_asset_ids`) tagged with that Task Statement.
- **TT (Pri / Sec)** and **Mock (Pri / Sec):** Active Topic Test and Mock Exam items tagged as primary vs. secondary.

| TS | Title | v1.2 | Lessons | Beats | Beat Widgets (Hands-on) | Quizzes | TT (Pri / Sec) | Mock (Pri / Sec) | Total Primary | Status / Notes |
| --- | --- | :---: | ---: | ---: | :---: | ---: | :---: | :---: | ---: | --- |
| `1.1` | Design and implement agentic loops for autonomous task execution | — | 2 | 8 | 8 (7) | 6 | 8 / 0 | 11 / 0 | 19 | Complete |
| `1.2` | Orchestrate multi-agent systems with coordinator-subagent patterns | — | 3 | 11 | 7 (1) | 7 | 7 / 10 | 9 / 12 | 16 | Complete |
| `1.3` | Configure subagent invocation, context passing, and spawning | — | 2 | 8 | 6 (1) | 6 | 7 / 2 | 8 / 2 | 15 | Complete |
| `1.4` | Implement multi-step workflows with enforcement and handoff patterns | — | 3 | 10 | 7 (3) +1 sim | 5 | 4 / 6 | 9 / 16 | 13 | Complete |
| `1.5` | Apply Agent SDK hooks for tool call interception and data normalization | — | 2 | 8 | 6 (4) +1 sim | 4 | 4 / 3 | 11 / 12 | 15 | Complete |
| `1.6` | Design task decomposition strategies for complex workflows | — | 1 | 4 | 3 (0) | 3 | 4 / 0 | 8 / 1 | 12 | No hands-on lab |
| `1.7` | Manage session state, resumption, and forking | — | 1 | 4 | 4 (1) | 3 | 4 / 0 | 8 / 0 | 12 | Complete |
| `2.1` | Design effective tool interfaces with clear descriptions and boundaries | — | 2 | 6 | 5 (5) | 3 | 4 / 6 | 8 / 5 | 12 | Complete |
| `2.2` | Implement structured error responses for MCP tools | — | 1 | 4 | 4 (4) | 3 | 6 / 2 | 10 / 6 | 16 | Complete |
| `2.3` | Distribute tools appropriately across agents and configure tool choice | — | 1 | 4 | 4 (2) | 3 | 4 / 3 | 10 / 12 | 14 | Complete |
| `2.4` | Integrate MCP servers into Claude Code and agent workflows | — | 2 | 8 | 5 (1) | 6 | 8 / 0 | 9 / 0 | 17 | Complete (`2.3.1` beat 4 updated) |
| `2.5` | Select and apply built-in tools effectively | — | 1 | 4 | 3 (2) | 3 | 6 / 0 | 7 / 5 | 13 | Complete |
| `3.1` | Configure CLAUDE.md files with appropriate hierarchy, scoping, and modular organization | v1.2 | 3 | 12 | 10 (6) | 8 | 9 / 4 | 9 / 8 | 18 | Complete |
| `3.2` | Create and configure custom slash commands and skills | — | 2 | 8 | 6 (3) | 4 | 8 / 0 | 8 / 0 | 16 | Complete |
| `3.3` | Apply path-specific rules for conditional convention loading | — | 2 | 7 | 6 (4) | 5 | 5 / 3 | 8 / 2 | 13 | Complete |
| `3.4` | Determine when to use Plan Mode versus direct execution | — | 1 | 4 | 3 (0) | 3 | 4 / 1 | 7 / 3 | 11 | No hands-on lab |
| `3.5` | Apply iterative refinement techniques for progressive improvement | — | 1 | 4 | 3 (0) | 3 | 4 / 0 | 8 / 2 | 12 | No hands-on lab |
| `3.6` | Integrate Claude Code into CI/CD pipelines and automated code review | v1.2 | 2 | 8 | 5 (2) | 6 | 8 / 0 | 8 / 8 | 16 | Complete |
| `4.1` | Design prompts with explicit criteria to improve precision and reduce false positives | — | 1 | 4 | 3 (0) | 3 | 4 / 5 | 8 / 9 | 12 | No hands-on lab |
| `4.2` | Apply few-shot prompting to improve output consistency and quality | — | 1 | 4 | 3 (0) | 3 | 4 / 0 | 8 / 1 | 12 | No hands-on lab |
| `4.3` | Enforce structured output using tool use and JSON schemas | — | 2 | 7 | 6 (5) +1 sim | 5 | 7 / 8 | 8 / 14 | 15 | Complete |
| `4.4` | Implement validation, retry, and feedback loops for extraction quality | — | 2 | 8 | 6 (3) +1 sim | 5 | 7 / 2 | 8 / 4 | 15 | Complete |
| `4.5` | Design efficient batch processing strategies | — | 1 | 4 | 4 (3) | 3 | 6 / 0 | 8 / 0 | 14 | Complete |
| `4.6` | Design multi-instance and multi-pass review architectures | — | 1 | 4 | 3 (1) | 3 | 6 / 1 | 8 / 3 | 14 | Complete |
| `5.1` | Manage conversation context to preserve critical information across long interactions | v1.2 | 2 | 7 | 7 (7) | 5 | 5 / 4 | 11 / 21 | 16 | Complete |
| `5.2` | Design effective escalation and ambiguity resolution patterns | — | 1 | 4 | 2 (1) | 3 | 4 / 1 | 6 / 7 | 10 | 2 unique widgets |
| `5.3` | Implement error propagation strategies across multi-agent systems | — | 1 | 4 | 3 (1) | 3 | 4 / 1 | 5 / 5 | 9 | Complete |
| `5.4` | Manage context effectively in large codebase exploration | — | 2 | 3 | 3 (3) | 1 | 3 / 1 | 5 / 2 | 8 | Leanest (3 beats, 1 Quiz) |
| `5.5` | Design human review workflows and confidence calibration | — | 1 | 4 | 3 (1) | 3 | 4 / 0 | 4 / 1 | 8 | Complete |
| `5.6` | Preserve information provenance and handle uncertainty in multi-source synthesis | — | 1 | 4 | 3 (1) | 3 | 4 / 0 | 5 / 6 | 9 | Complete |

## Coverage Gap Audit

### 1. Hard Coverage Requirements (Pass / Fail)

- **Every Task Statement taught in >= 1 Teaching beat:** **PASS (30/30)** — range `3` to `12` Teaching beats per Task Statement across all 38 Lessons (152 Teaching beats total).
- **Every Task Statement has >= 1 Interactive Widget:** **PASS (30/30)** — range `2` to `10` unique beat-mounted Interactive Widgets per Task Statement, plus `1` to `8` ungraded Lesson Quiz `concept_check` widgets.
- **Every Task Statement has >= 1 graded Topic Test and Mock Exam item:** **PASS (30/30)** — range `3`–`9` primary active Topic Test items and `4`–`11` primary active Mock Exam items per Task Statement (`8`–`19` total primary graded items per Task Statement).
- **Graded item `teaching_steps` link integrity:** **PASS (402/402)** — every active Topic Test (`162`) and Mock Exam (`240`) item links to 1–2 existing Teaching beats whose Lesson covers its `primary_task_statement_id` (`139/152` Teaching beats directly linked).
- **Syllabus scope audit (`content/syllabus.yaml`):** **PASS (30/30)** — every skill named in all 30 Task Statement descriptions in `syllabus.yaml` is taught in learner-visible Teaching beat explanations (`learner.explain`) and/or beat-mounted widgets across the 38 Lessons (with plain-English phrasing alongside official Exam Guide terminology and `checked_facts` reconciling Exam Guide v1.2 vs. current Claude docs where behavior evolved).

### 2. Thin Task Statements & Follow-Up Issue Candidates (Non-Blocking)

1. **Graded-item vs. Teaching beat thin-coverage finding (resolved during `#183`):**
   - **Task Statement `2.4`** (`item_mk3_s3_02_v3`, `mock-exam-3`): The `#183` audit flagged a thin coverage link to Lesson `2.3.1` Teaching beat 4 (`beat_4_existing_vs_custom_servers`). **Resolved:** Lesson `2.3.1` Teaching beat 4 was expanded in Spec 4 so the full Task Statement `2.4` scope is taught in place (ID-only record; no private item wording or tested facts recorded here).
2. **Task Statements without a hands-on lab/inspector widget (`what_if_lab`, `request_lab`, `simulation_lab`, or `config_inspector`) on their Teaching beats (5 Task Statements):**
   - **`1.6`** (`1.4.1`), **`3.4`** (`3.3.1`), **`3.5`** (`3.3.2`), **`4.1`** (`4.1.1`), and **`4.2`** (`4.1.2`) each currently pair 1 `scenario_walkthrough` + 2 `concept_check` beat widgets (`0` hands-on lab/inspector widgets). All five pass the >= 1 interactive widget check via decision walkthroughs and concept checks, but are prime candidates if we expand Spec-3-style `what_if_lab` / `request_lab` coverage.
   - Additionally, **`5.2`** (`5.2.1`) has only **2** unique beat widgets across its 4 Teaching beats (`asset_d5_t2_l1_handover_lab` on beat 1; `asset_d5_t2_l1_escalation_walkthrough` reused on beats 2–4).
3. **Leanest Task Statement by Teaching beat and Quiz footprint (`5.4`):**
   - **`5.4`** has **3** directly tagged Teaching beats (`5.1.2` beats 3–4 and `5.2.2` beat 3's cross-tagged crash-recovery lab; `5.1.2` beat 4 also cross-references `1.4.2` beat 4 for crash-recovery state-export manifests) and **1** Lesson Quiz check (`asset_d5_t1_l2_quiz_3`), with `3` primary Topic Test items and `5` primary Mock Exam items. All syllabus sub-skills (`scratchpad` files, subagent discovery isolation, crash-recovery state-export manifests, `/compact`) are covered, though `5.4` has the smallest dedicated practice footprint.
4. **Cross-Task-Statement asset-tagging metadata hygiene (3 active items + 1 Lesson tag):**
   - Three active Mock Exam items link a secondary Task Statement beat alongside a primary Task Statement beat inside the same multi-Task-Statement Lesson (all pass `runTeachingStepCheck` because Lesson-level `task_statement_ids` includes both): `item_mk1_s2_03_v2` (primary `1.2`, secondary `1.3` -> `1.2.2 Step 2` widget tagged `1.3` only + `1.2.1 Step 2`), `item_mk2_s2_15_v2` and `item_mk3_s3_14_v3` (both primary `5.4`, secondary `5.1` -> `5.1.2 Step 2` widget tagged `5.1` only + `5.1.2 Step 4`).
   - Lesson `1.4.1` (`topic-1-4-lesson-1`) declares `task_statement_ids: ["1.6", "1.4"]`, while all four of its Beat widgets and all three Quiz assets are tagged `["1.6"]` only.

---

## Domain 1: Agentic Architecture & Orchestration (27%)

### Task Statement 1.1: Design and implement agentic loops for autonomous task execution

- **Topics:** `topic-1-1` (Agentic Loop Mechanics & Model-Driven Control)
- **Exam Guide Scope (`syllabus.yaml`):** Manage the iterative model-tool execution lifecycle by inspecting API stop_reason values (tool_use, end_turn, max_tokens), returning tool results cleanly, and enforcing safe termination boundaries without brittle heuristic parsing.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `8` unique Beat Widget(s) (`7` hands-on lab/inspector) · `6` Lesson Quiz check(s) · Topic Tests: `8` primary / `0` secondary · Mock Exams: `11` primary / `0` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.1.1 Step 1** (`topic-1-1-lesson-1`) | `beat_1_loop_structure` | The Model-Driven While Loop | An agent is a loop | `asset_d1_t1_l1_visit_request` (`request_lab`) |
| **1.1.1 Step 2** (`topic-1-1-lesson-1`) | `beat_2_stop_reason_branching` | Branching Strictly on stop_reason | Deciding when the loop ends | `asset_d1_t1_l1_stop_rule_lab` (`what_if_lab`) |
| **1.1.1 Step 3** (`topic-1-1-lesson-1`) | `beat_3_tool_result_feedback` | Preserving Assistant Blocks & Matching tool_use_id | Match every answer to its request | `asset_d1_t1_l1_next_message` (`request_lab`) |
| **1.1.1 Step 4** (`topic-1-1-lesson-1`) | `beat_4_termination_antipatterns` | Safety Round Limits vs. Primary Termination | Putting a limit on rounds | `asset_d1_t1_l1_round_limit_lab` (`what_if_lab`) |
| **1.1.2 Step 1** (`topic-1-1-lesson-2`) | `beat_1_dispatch_tool_use` | Stepping Through tool_use Dispatch | Follow one round through the loop | `asset_d1_t1_l2_loop_sim` (`simulation_lab`) |
| **1.1.2 Step 2** (`topic-1-1-lesson-2`) | `beat_2_error_recovery_loop` | In-Loop Recovery with is_error: true | When a tool call fails | `asset_d1_t1_l2_recovery_check` (`concept_check`) |
| **1.1.2 Step 3** (`topic-1-1-lesson-2`) | `beat_3_clean_end_turn` | Verifying Clean end_turn Completion | When the work is finished | `asset_d1_t1_l2_broken_tool_lab` (`what_if_lab`) |
| **1.1.2 Step 4** (`topic-1-1-lesson-2`) | `beat_4_diagnose_prose_trap` | Injecting & Diagnosing the Prose-Parsing Fault | Test two tempting shortcuts | `asset_d1_t1_l2_shortcuts_lab` (`what_if_lab`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t1_l1_visit_request` | `request_lab` | Move Ana's dental visit | 1.1.1 Step 1 |
| `asset_d1_t1_l1_stop_rule_lab` | `what_if_lab` | Handling four example replies | 1.1.1 Step 2 |
| `asset_d1_t1_l1_next_message` | `request_lab` | Build the next message | 1.1.1 Step 3 |
| `asset_d1_t1_l1_round_limit_lab` | `what_if_lab` | Warehouse stock check and stuck job | 1.1.1 Step 4 |
| `asset_d1_t1_l2_loop_sim` | `simulation_lab` | Agentic Loop Debugger (stop_reason & Tool Error Recovery) | 1.1.2 Step 1; also Tutor on-demand on 1.1.1 Step 2, 1.1.2 Step 3, 1.1.2 Step 4 |
| `asset_d1_t1_l2_recovery_check` | `concept_check` | Quick check: Handling Tool Failures Inside an Agentic Loop | 1.1.2 Step 2 |
| `asset_d1_t1_l2_broken_tool_lab` | `what_if_lab` | A tool that stays broken | 1.1.2 Step 3 |
| `asset_d1_t1_l2_shortcuts_lab` | `what_if_lab` | Two tempting shortcuts | 1.1.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (6):** `asset_d1_t1_l1_quiz_1` (1.1.1 Q1), `asset_d1_t1_l1_quiz_2` (1.1.1 Q2), `asset_d1_t1_l1_quiz_3` (1.1.1 Q3), `asset_d1_t1_l2_quiz_1` (1.1.2 Q1), `asset_d1_t1_l2_quiz_2` (1.1.2 Q2), `asset_d1_t1_l2_quiz_3` (1.1.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (8):**
- **`tt-1-1-end`** (8): `item_tt_d1_t1_end_01_v2`, `item_tt_d1_t1_end_02_v2`, `item_tt_d1_t1_end_03_v2`, `item_tt_d1_t1_end_04_v2`, `item_tt_d1_t1_end_05_v2`, `item_tt_d1_t1_end_06_v2`, `item_tt_d1_t1_end_07_v2`, `item_tt_d1_t1_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (11):**
- **`mock-exam-1`** (3): `item_mk1_s1_01_v2`, `item_mk1_s1_02_v2`, `item_mk1_s2_01_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_01_v2`, `item_mk2_s3_01_v2`
- **`mock-exam-3`** (3): `item_mk3_s1_01_v2`, `item_mk3_s1_02_v2`, `item_mk3_s2_01_v2`
- **`mock-exam-4`** (3): `item_mk4_s1_01_v3`, `item_mk4_s1_02_v2`, `item_mk4_s2_01_v3`

**Mock Exams — Secondary (0):**
_None_

---

### Task Statement 1.2: Orchestrate multi-agent systems with coordinator-subagent patterns

- **Topics:** `topic-1-2` (Multi-Agent Orchestration & Subagent Spawning)
- **Exam Guide Scope (`syllabus.yaml`):** Structure hub-and-spoke coordinator architectures that decompose goals across focused subagents with scoped responsibilities, bounded permissions, and structured result synthesis.
- **Coverage Counts:** `3` Lesson(s) · `11` Teaching beat(s) · `7` unique Beat Widget(s) (`1` hands-on lab/inspector) · `7` Lesson Quiz check(s) · Topic Tests: `7` primary / `10` secondary · Mock Exams: `9` primary / `12` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.2.1 Step 1** (`topic-1-2-lesson-1`) | `beat_1_hub_and_spoke` | Hub-and-Spoke Coordination vs. Peer Mesh Sprawl | Who talks to whom in a team of agents | `asset_d1_t2_l1_topology_arch` (`concept_check`) |
| **1.2.1 Step 2** (`topic-1-2-lesson-1`) | `beat_2_role_boundaries` | Full-Coverage, Non-Overlapping Role Decomposition | Divide a broad question | `asset_d1_t2_l1_delegation_walkthrough` (`scenario_walkthrough`) |
| **1.2.1 Step 3** (`topic-1-2-lesson-1`) | `beat_3_scoped_toolsets` | Least-Privilege Tool Scoping per Subagent | Choose tools for a subagent | `asset_d1_t2_l1_delegation_walkthrough` (`scenario_walkthrough`) |
| **1.2.1 Step 4** (`topic-1-2-lesson-1`) | `beat_4_synthesis_governance` | Goal-Oriented Delegation & Concise Return Payloads | What a subagent sends back | `asset_d1_t2_l1_delegation_walkthrough` (`scenario_walkthrough`) |
| **1.2.2 Step 1** (`topic-1-2-lesson-2`) | `beat_1_context_isolation` | Subagent Context Isolation & Complete Task Briefs | What a new subagent knows | `asset_d1_t2_l2_spawning_walkthrough` (`scenario_walkthrough`) *(shared: 1.3, 1.2)* |
| **1.2.2 Step 3** (`topic-1-2-lesson-2`) | `beat_3_parallel_task_fanout` | Parallel Subagent Invocation & Per-Worker Model Tiering | Run several workers | `asset_d1_t2_l2_spawning_walkthrough` (`scenario_walkthrough`) *(shared: 1.3, 1.2)* |
| **1.2.2 Step 4** (`topic-1-2-lesson-2`) | `beat_4_coordinator_refinement` | Targeted Follow-Up Passes & Preventing Leaf-Worker Recursion | When a report comes back incomplete | `asset_d1_t2_l2_refinement_check` (`concept_check`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 1** *(Lab)* (`topic-1-2-lesson-3`) | `beat_1_coordinator_contract` | Meridian Coordinator & Specialist Contracts | Set up a worker's tools and brief | `asset_d1_t2_l3_ex4_arch` (`config_inspector`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 2** *(Lab)* (`topic-1-2-lesson-3`) | `beat_2_parallel_dispatch_loop` | Parallel Subagent Fan-Out Inside the Coordinator Loop | Read a worker's error report | `asset_d1_t2_l3_ex4_loop_sim` (`scenario_walkthrough`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 3** *(Lab)* (`topic-1-2-lesson-3`) | `beat_3_explicit_payload_and_gaps` | Explicit Context Passing & Coverage-Gap Re-Dispatch | Follow a fact from agent to agent | `asset_d1_t2_l3_ex4_check` (`concept_check`) *(shared: 1.3, 1.2)* |
| **1.2.3 Step 4** *(Lab)* (`topic-1-2-lesson-3`) | `beat_4_synthesis_verification` | Provenance-Preserving Synthesis Over Conflicting Sources | Finish a report that isn't tidy | `asset_d1_t2_l3_ex4_loop_sim` (`scenario_walkthrough`) *(shared: 1.2, 1.3)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t2_l1_topology_arch` | `concept_check` | Quick check: Fixing Peer-to-Peer Agent Loops | 1.2.1 Step 1 |
| `asset_d1_t2_l1_delegation_walkthrough` | `scenario_walkthrough` | Walkthrough: Designing Bramble Cloud's Release Audit | 1.2.1 Step 2, 1.2.1 Step 3, 1.2.1 Step 4 |
| `asset_d1_t2_l2_spawning_walkthrough` | `scenario_walkthrough` | Debugging Subagent Context Passing & Parallel Dispatch | 1.2.2 Step 1, 1.2.2 Step 3 |
| `asset_d1_t2_l2_refinement_check` | `concept_check` | Quick check: Following Up on a Missing Piece | 1.2.2 Step 4 |
| `asset_d1_t2_l3_ex4_arch` | `config_inspector` | Set Up filing_extractor for PJM | 1.2.3 Step 1 |
| `asset_d1_t2_l3_ex4_loop_sim` | `scenario_walkthrough` | Walkthrough: Running Meridian Grid's Research Team | 1.2.3 Step 2, 1.2.3 Step 4 |
| `asset_d1_t2_l3_ex4_check` | `concept_check` | Quick check: A Checker That Can't Confirm Anything | 1.2.3 Step 3 |

- **Lesson Quiz `concept_check` widgets (7):** `asset_d1_t2_l1_quiz_1` (1.2.1 Q1), `asset_d1_t2_l1_quiz_2` (1.2.1 Q2), `asset_d1_t2_l1_quiz_3` (1.2.1 Q3), `asset_d1_t2_l2_quiz_3` (1.2.2 Q3), `asset_d1_t2_l3_quiz_1` (1.2.3 Q1), `asset_d1_t2_l3_quiz_2` (1.2.3 Q2), `asset_d1_t2_l3_quiz_3` (1.2.3 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (7):**
- **`tt-1-2-end`** (4): `item_tt_d1_t2_end_01_v2`, `item_tt_d1_t2_end_03_v2`, `item_tt_d1_t2_end_05_v2`, `item_tt_d1_t2_end_07_v3`
- **`tt-1-2-mid`** (3): `item_tt_d1_t2_mid_01_v2`, `item_tt_d1_t2_mid_02_v2`, `item_tt_d1_t2_mid_05_v2`

**Topic Tests — Secondary (10):**
- **`tt-1-2-end`** (4): `item_tt_d1_t2_end_02_v3`, `item_tt_d1_t2_end_04_v2`, `item_tt_d1_t2_end_06_v2`, `item_tt_d1_t2_end_08_v2`
- **`tt-1-2-mid`** (2): `item_tt_d1_t2_mid_04_v2`, `item_tt_d1_t2_mid_06_v2`
- **`tt-5-1-end`** (1): `item_tt_d5_t1_end_08_v2`
- **`tt-5-2-end`** (2): `item_tt_d5_t2_end_06_v2`, `item_tt_d5_t2_end_08_v2`
- **`tt-5-3-end`** (1): `item_tt_d5_t3_end_08_v2`

**Mock Exams — Primary (9):**
- **`mock-exam-1`** (2): `item_mk1_s2_02_v2`, `item_mk1_s2_03_v2`
- **`mock-exam-2`** (3): `item_mk2_s1_02_v2`, `item_mk2_s3_02_v2`, `item_mk2_s3_03_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_03_v2`, `item_mk3_s2_02_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_03_v2`, `item_mk4_s2_02_v2`

**Mock Exams — Secondary (12):**
- **`mock-exam-1`** (3): `item_mk1_s2_05_v2`, `item_mk1_s2_07_v2`, `item_mk1_s2_11_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_03_v2`, `item_mk2_s1_08_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_05_v2`, `item_mk3_s1_08_v2`
- **`mock-exam-4`** (5): `item_mk4_s1_04_v3`, `item_mk4_s2_03_v2`, `item_mk4_s2_05_v2`, `item_mk4_s2_09_v2`, `item_mk4_s3_15_v2`

#### Coverage Notes & Flags

- Cross-Task-Statement link hygiene: `item_mk1_s2_03_v2` (primary `1.2`, secondary `1.3`) lists `1.2.2 Step 2` (`beat_2_agent_definition_contract`, whose widget asset is tagged `1.3` only while Lesson `1.2.2` covers `1.3` & `1.2`) alongside `1.2.1 Step 2` (`1.2`).

---

### Task Statement 1.3: Configure subagent invocation, context passing, and spawning

- **Topics:** `topic-1-2` (Multi-Agent Orchestration & Subagent Spawning)
- **Exam Guide Scope (`syllabus.yaml`):** Configure explicit AgentDefinition declarations, pass curated context payloads across isolated subagent boundaries without assuming implicit conversation inheritance, and invoke independent subagents concurrently.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `6` unique Beat Widget(s) (`1` hands-on lab/inspector) · `6` Lesson Quiz check(s) · Topic Tests: `7` primary / `2` secondary · Mock Exams: `8` primary / `2` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.2.2 Step 1** (`topic-1-2-lesson-2`) | `beat_1_context_isolation` | Subagent Context Isolation & Complete Task Briefs | What a new subagent knows | `asset_d1_t2_l2_spawning_walkthrough` (`scenario_walkthrough`) *(shared: 1.3, 1.2)* |
| **1.2.2 Step 2** (`topic-1-2-lesson-2`) | `beat_2_agent_definition_contract` | Authoring Programmatic AgentDefinition Contracts & Coordinator Wiring | Wire up AgentDefinition and start subagents | `asset_d1_t2_l2_isolation_check` (`concept_check`) |
| **1.2.2 Step 3** (`topic-1-2-lesson-2`) | `beat_3_parallel_task_fanout` | Parallel Subagent Invocation & Per-Worker Model Tiering | Run several workers | `asset_d1_t2_l2_spawning_walkthrough` (`scenario_walkthrough`) *(shared: 1.3, 1.2)* |
| **1.2.2 Step 4** (`topic-1-2-lesson-2`) | `beat_4_coordinator_refinement` | Targeted Follow-Up Passes & Preventing Leaf-Worker Recursion | When a report comes back incomplete | `asset_d1_t2_l2_refinement_check` (`concept_check`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 1** *(Lab)* (`topic-1-2-lesson-3`) | `beat_1_coordinator_contract` | Meridian Coordinator & Specialist Contracts | Set up a worker's tools and brief | `asset_d1_t2_l3_ex4_arch` (`config_inspector`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 2** *(Lab)* (`topic-1-2-lesson-3`) | `beat_2_parallel_dispatch_loop` | Parallel Subagent Fan-Out Inside the Coordinator Loop | Read a worker's error report | `asset_d1_t2_l3_ex4_loop_sim` (`scenario_walkthrough`) *(shared: 1.2, 1.3)* |
| **1.2.3 Step 3** *(Lab)* (`topic-1-2-lesson-3`) | `beat_3_explicit_payload_and_gaps` | Explicit Context Passing & Coverage-Gap Re-Dispatch | Follow a fact from agent to agent | `asset_d1_t2_l3_ex4_check` (`concept_check`) *(shared: 1.3, 1.2)* |
| **1.2.3 Step 4** *(Lab)* (`topic-1-2-lesson-3`) | `beat_4_synthesis_verification` | Provenance-Preserving Synthesis Over Conflicting Sources | Finish a report that isn't tidy | `asset_d1_t2_l3_ex4_loop_sim` (`scenario_walkthrough`) *(shared: 1.2, 1.3)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t2_l2_spawning_walkthrough` | `scenario_walkthrough` | Debugging Subagent Context Passing & Parallel Dispatch | 1.2.2 Step 1, 1.2.2 Step 3 |
| `asset_d1_t2_l2_isolation_check` | `concept_check` | Quick check: AgentDefinition & Subagent Setup | 1.2.2 Step 2 |
| `asset_d1_t2_l2_refinement_check` | `concept_check` | Quick check: Following Up on a Missing Piece | 1.2.2 Step 4 |
| `asset_d1_t2_l3_ex4_arch` | `config_inspector` | Set Up filing_extractor for PJM | 1.2.3 Step 1 |
| `asset_d1_t2_l3_ex4_loop_sim` | `scenario_walkthrough` | Walkthrough: Running Meridian Grid's Research Team | 1.2.3 Step 2, 1.2.3 Step 4 |
| `asset_d1_t2_l3_ex4_check` | `concept_check` | Quick check: A Checker That Can't Confirm Anything | 1.2.3 Step 3 |

- **Lesson Quiz `concept_check` widgets (6):** `asset_d1_t2_l2_quiz_1` (1.2.2 Q1), `asset_d1_t2_l2_quiz_2` (1.2.2 Q2), `asset_d1_t2_l2_quiz_3` (1.2.2 Q3), `asset_d1_t2_l3_quiz_1` (1.2.3 Q1), `asset_d1_t2_l3_quiz_2` (1.2.3 Q2), `asset_d1_t2_l3_quiz_3` (1.2.3 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (7):**
- **`tt-1-2-end`** (4): `item_tt_d1_t2_end_02_v3`, `item_tt_d1_t2_end_04_v2`, `item_tt_d1_t2_end_06_v2`, `item_tt_d1_t2_end_08_v2`
- **`tt-1-2-mid`** (3): `item_tt_d1_t2_mid_03_v2`, `item_tt_d1_t2_mid_04_v2`, `item_tt_d1_t2_mid_06_v2`

**Topic Tests — Secondary (2):**
- **`tt-1-2-end`** (1): `item_tt_d1_t2_end_01_v2`
- **`tt-1-2-mid`** (1): `item_tt_d1_t2_mid_02_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s2_04_v3`, `item_mk1_s2_05_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_03_v2`, `item_mk2_s3_04_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_04_v2`, `item_mk3_s1_05_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_04_v3`, `item_mk4_s2_03_v2`

**Mock Exams — Secondary (2):**
- **`mock-exam-1`** (1): `item_mk1_s2_03_v2`
- **`mock-exam-3`** (1): `item_mk3_s3_15_v2`

---

### Task Statement 1.4: Implement multi-step workflows with enforcement and handoff patterns

- **Topics:** `topic-1-3` (Workflow Enforcement, SDK Hooks & Handoffs)
- **Exam Guide Scope (`syllabus.yaml`):** Enforce mandatory prerequisite steps programmatically rather than relying on prompt instructions alone, and build complete structured handoff packets when escalating to human operators.
- **Coverage Counts:** `3` Lesson(s) · `10` Teaching beat(s) · `7` unique Beat Widget(s) (`3` hands-on lab/inspector, plus `1` Tutor on-demand simulator) · `5` Lesson Quiz check(s) · Topic Tests: `4` primary / `6` secondary · Mock Exams: `9` primary / `16` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.3.1 Step 1** (`topic-1-3-lesson-1`) | `beat_1_deterministic_vs_probabilistic` | Why Prompt Instructions Cannot Guarantee Prerequisites | When a step must never be skipped | `asset_d1_t3_l1_gate_arch` (`concept_check`) |
| **1.3.1 Step 2** (`topic-1-3-lesson-1`) | `beat_2_session_scoped_state` | Per-Session Isolation Under Concurrency | One hook, many chats | `asset_d1_t3_l1_handoff_walkthrough` (`scenario_walkthrough`) |
| **1.3.1 Step 3** (`topic-1-3-lesson-1`) | `beat_3_approval_boundaries` | Interactive Approvals with canUseTool | Pause for a person's approval | `asset_d1_t3_l1_approval_check` (`concept_check`) |
| **1.3.1 Step 4** (`topic-1-3-lesson-1`) | `beat_4_structured_handoff_packets` | Complete Structured Human Escalation Handoffs | Hand a case to a person | `asset_d1_t3_l1_handoff_walkthrough` (`scenario_walkthrough`) |
| **1.3.2 Step 1** (`topic-1-3-lesson-2`) | `beat_1_hook_events_and_matchers` | Selecting Exact Case-Sensitive Lifecycle Hook Events | Choose when a hook runs, and for which tool | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.2 Step 2** (`topic-1-3-lesson-2`) | `beat_2_pretooluse_deny_and_reason` | Blocking via Exit Code 2 or JSON Deny, and Rewriting Inputs via updatedInput | Block a call, or change it | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.2 Step 4** (`topic-1-3-lesson-2`) | `beat_4_hook_config_audit` | Narrow MCP Regex Matchers, Config Locations, and Handler Audits | Finish the file and check it over | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.3 Step 1** *(Lab)* (`topic-1-3-lesson-3`) | `beat_1_kestrel_prereq_gate` | Enforcing Session-Scoped Member Verification | Keep strangers out of a booking | `asset_d1_t3_l3_booking_gate_lab` (`what_if_lab`) *(shared: 1.4, 1.5)* |
| **1.3.3 Step 3** *(Lab)* (`topic-1-3-lesson-3`) | `beat_3_kestrel_pre_deny` | Blocking Over-Limit Calls Deterministically in PreToolUse | When the answer is no | `asset_d1_t3_l3_ex1_check` (`concept_check`) *(shared: 1.5, 1.4)* |
| **1.3.3 Step 4** *(Lab)* (`topic-1-3-lesson-3`) | `beat_4_kestrel_tier2_handoff` | Enforcing the Hall Limit & Complete Manager Handoff | Hold the limit, and hand Marta over | `asset_d1_t3_l3_hall_limit_lab` (`what_if_lab`) *(shared: 1.4, 1.5)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t3_l1_gate_arch` | `concept_check` | Quick Check: Which Rules Need Code? | 1.3.1 Step 1 |
| `asset_d1_t3_l1_handoff_walkthrough` | `scenario_walkthrough` | Walkthrough: Harborline's Warranty Agent | 1.3.1 Step 2, 1.3.1 Step 4 |
| `asset_d1_t3_l1_approval_check` | `concept_check` | Quick Check: The Show Nobody Approved | 1.3.1 Step 3 |
| `asset_d1_t3_l2_hooks_config` | `config_inspector` | Repair the Billing Agent's Hooks | 1.3.2 Step 1, 1.3.2 Step 2, 1.3.2 Step 4 |
| `asset_d1_t3_l3_booking_gate_lab` | `what_if_lab` | Who sees Marta's bookings | 1.3.3 Step 1 |
| `asset_d1_t3_l3_ex1_check` | `concept_check` | Quick Check: What Should Claude Read? | 1.3.3 Step 3 |
| `asset_d1_t3_l3_hall_limit_lab` | `what_if_lab` | The hall for a weekend | 1.3.3 Step 4 |
| `asset_d1_t3_l3_ex1_hook_lab` | `simulation_lab` | Kestrel Outdoors Support Hooks & Escalation | Tutor on-demand (`another_way_simulators`): 1.3.1 Step 4, 1.3.3 Step 1, 1.3.3 Step 2, 1.3.3 Step 4 |

- **Lesson Quiz `concept_check` widgets (5):** `asset_d1_t3_l1_quiz_1` (1.3.1 Q1), `asset_d1_t3_l1_quiz_2` (1.3.1 Q2), `asset_d1_t3_l1_quiz_3` (1.3.1 Q3), `asset_d1_t3_l3_quiz_1` (1.3.3 Q1), `asset_d1_t3_l3_quiz_3` (1.3.3 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-1-3-end`** (4): `item_tt_d1_t3_end_02_v2`, `item_tt_d1_t3_end_04_v2`, `item_tt_d1_t3_end_06_v2`, `item_tt_d1_t3_end_08_v2`

**Topic Tests — Secondary (6):**
- **`tt-1-3-end`** (2): `item_tt_d1_t3_end_01_v2`, `item_tt_d1_t3_end_07_v2`
- **`tt-1-4-end`** (2): `item_tt_d1_t4_end_07_v2`, `item_tt_d1_t4_end_08_v2`
- **`tt-5-2-end`** (2): `item_tt_d5_t2_end_02_v2`, `item_tt_d5_t2_end_04_v2`

**Mock Exams — Primary (9):**
- **`mock-exam-1`** (2): `item_mk1_s1_03_v2`, `item_mk1_s1_04_v2`
- **`mock-exam-2`** (3): `item_mk2_s1_04_v2`, `item_mk2_s1_05_v3`, `item_mk2_s3_05_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_06_v2`, `item_mk3_s2_03_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_05_v2`, `item_mk4_s1_06_v3`

**Mock Exams — Secondary (16):**
- **`mock-exam-1`** (4): `item_mk1_s1_05_v2`, `item_mk1_s1_12_v3`, `item_mk1_s1_14_v2`, `item_mk1_s2_06_v2`
- **`mock-exam-2`** (3): `item_mk2_s1_06_v2`, `item_mk2_s1_12_v2`, `item_mk2_s1_14_v2`
- **`mock-exam-3`** (4): `item_mk3_s1_07_v2`, `item_mk3_s2_04_v2`, `item_mk3_s3_13_v2`, `item_mk3_s4_15_v2`
- **`mock-exam-4`** (5): `item_mk4_s1_02_v2`, `item_mk4_s1_07_v2`, `item_mk4_s1_09_v2`, `item_mk4_s1_12_v3`, `item_mk4_s1_14_v2`

#### Coverage Notes & Flags

- Lesson `1.4.1` (`topic-1-4-lesson-1`) also lists `1.4` as a secondary Lesson-level tag (deterministic code gates in Step 2), though all four of its Beat widget assets are tagged `1.6` only.

---

### Task Statement 1.5: Apply Agent SDK hooks for tool call interception and data normalization

- **Topics:** `topic-1-3` (Workflow Enforcement, SDK Hooks & Handoffs)
- **Exam Guide Scope (`syllabus.yaml`):** Configure PreToolUse and PostToolUse hooks to deterministically block policy violations, enforce runtime compliance boundaries, and normalize heterogeneous tool outputs before the model reasons over them.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `6` unique Beat Widget(s) (`4` hands-on lab/inspector, plus `1` Tutor on-demand simulator) · `4` Lesson Quiz check(s) · Topic Tests: `4` primary / `3` secondary · Mock Exams: `11` primary / `12` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.3.2 Step 1** (`topic-1-3-lesson-2`) | `beat_1_hook_events_and_matchers` | Selecting Exact Case-Sensitive Lifecycle Hook Events | Choose when a hook runs, and for which tool | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.2 Step 2** (`topic-1-3-lesson-2`) | `beat_2_pretooluse_deny_and_reason` | Blocking via Exit Code 2 or JSON Deny, and Rewriting Inputs via updatedInput | Block a call, or change it | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.2 Step 3** (`topic-1-3-lesson-2`) | `beat_3_posttooluse_normalization` | Normalizing Raw Outputs in PostToolUse and Lifecycle Event Timing | Fix data Claude would misread | `asset_d1_t3_l2_hook_choice_check` (`concept_check`) |
| **1.3.2 Step 4** (`topic-1-3-lesson-2`) | `beat_4_hook_config_audit` | Narrow MCP Regex Matchers, Config Locations, and Handler Audits | Finish the file and check it over | `asset_d1_t3_l2_hooks_config` (`config_inspector`) *(shared: 1.5, 1.4)* |
| **1.3.3 Step 1** *(Lab)* (`topic-1-3-lesson-3`) | `beat_1_kestrel_prereq_gate` | Enforcing Session-Scoped Member Verification | Keep strangers out of a booking | `asset_d1_t3_l3_booking_gate_lab` (`what_if_lab`) *(shared: 1.4, 1.5)* |
| **1.3.3 Step 2** *(Lab)* (`topic-1-3-lesson-3`) | `beat_2_kestrel_post_normalize` | Normalizing Raw Booking Payloads in PostToolUse | Give Claude data it can read | `asset_d1_t3_l3_court_state_lab` (`what_if_lab`) |
| **1.3.3 Step 3** *(Lab)* (`topic-1-3-lesson-3`) | `beat_3_kestrel_pre_deny` | Blocking Over-Limit Calls Deterministically in PreToolUse | When the answer is no | `asset_d1_t3_l3_ex1_check` (`concept_check`) *(shared: 1.5, 1.4)* |
| **1.3.3 Step 4** *(Lab)* (`topic-1-3-lesson-3`) | `beat_4_kestrel_tier2_handoff` | Enforcing the Hall Limit & Complete Manager Handoff | Hold the limit, and hand Marta over | `asset_d1_t3_l3_hall_limit_lab` (`what_if_lab`) *(shared: 1.4, 1.5)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t3_l2_hooks_config` | `config_inspector` | Repair the Billing Agent's Hooks | 1.3.2 Step 1, 1.3.2 Step 2, 1.3.2 Step 4 |
| `asset_d1_t3_l2_hook_choice_check` | `concept_check` | Spot the Bug: Payouts and Ledger Lookups | 1.3.2 Step 3 |
| `asset_d1_t3_l3_booking_gate_lab` | `what_if_lab` | Who sees Marta's bookings | 1.3.3 Step 1 |
| `asset_d1_t3_l3_court_state_lab` | `what_if_lab` | Numbers into words | 1.3.3 Step 2 |
| `asset_d1_t3_l3_ex1_check` | `concept_check` | Quick Check: What Should Claude Read? | 1.3.3 Step 3 |
| `asset_d1_t3_l3_hall_limit_lab` | `what_if_lab` | The hall for a weekend | 1.3.3 Step 4 |
| `asset_d1_t3_l3_ex1_hook_lab` | `simulation_lab` | Kestrel Outdoors Support Hooks & Escalation | Tutor on-demand (`another_way_simulators`): 1.3.3 Step 1, 1.3.3 Step 2, 1.3.3 Step 4 |

- **Lesson Quiz `concept_check` widgets (4):** `asset_d1_t3_l2_quiz_1` (1.3.2 Q1), `asset_d1_t3_l2_quiz_2` (1.3.2 Q2), `asset_d1_t3_l2_quiz_3` (1.3.2 Q3), `asset_d1_t3_l3_quiz_2` (1.3.3 Q2)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-1-3-end`** (4): `item_tt_d1_t3_end_01_v2`, `item_tt_d1_t3_end_03_v2`, `item_tt_d1_t3_end_05_v2`, `item_tt_d1_t3_end_07_v2`

**Topic Tests — Secondary (3):**
- **`tt-1-3-end`** (3): `item_tt_d1_t3_end_02_v2`, `item_tt_d1_t3_end_06_v2`, `item_tt_d1_t3_end_08_v2`

**Mock Exams — Primary (11):**
- **`mock-exam-1`** (3): `item_mk1_s1_05_v2`, `item_mk1_s1_06_v2`, `item_mk1_s2_06_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_06_v2`, `item_mk2_s1_07_v2`
- **`mock-exam-3`** (3): `item_mk3_s1_07_v2`, `item_mk3_s2_04_v2`, `item_mk3_s2_05_v2`
- **`mock-exam-4`** (3): `item_mk4_s1_07_v2`, `item_mk4_s1_08_v2`, `item_mk4_s2_04_v2`

**Mock Exams — Secondary (12):**
- **`mock-exam-1`** (2): `item_mk1_s1_03_v2`, `item_mk1_s3_02_v2`
- **`mock-exam-2`** (4): `item_mk2_s1_04_v2`, `item_mk2_s2_02_v2`, `item_mk2_s3_05_v2`, `item_mk2_s3_13_v2`
- **`mock-exam-3`** (4): `item_mk3_s1_06_v2`, `item_mk3_s1_13_v2`, `item_mk3_s2_14_v2`, `item_mk3_s4_03_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_05_v2`, `item_mk4_s3_02_v2`

---

### Task Statement 1.6: Design task decomposition strategies for complex workflows

- **Topics:** `topic-1-4` (Task Decomposition, Session Resume & Forking)
- **Exam Guide Scope (`syllabus.yaml`):** Select appropriately between prompt chaining (per-file local analysis passes plus a separate cross-file integration pass to avoid attention dilution) and dynamic adaptive decomposition (mapping structure, identifying high-impact areas, and adapting a prioritized plan) based on task predictability and verification needs.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`0` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `8` primary / `1` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.4.1 Step 1** (`topic-1-4-lesson-1`) | `beat_1_predictability_spectrum` | Starting With the Simplest Effective Pattern | How much structure does a job need? | `asset_d1_t4_l1_simplicity_check` (`concept_check`) |
| **1.4.1 Step 2** (`topic-1-4-lesson-1`) | `beat_2_prompt_chaining_gates` | Deterministic Prompt Chaining With Code Gates | Break a job into separate calls | `asset_d1_t4_l1_decomp_walkthrough` (`scenario_walkthrough`) |
| **1.4.1 Step 3** (`topic-1-4-lesson-1`) | `beat_3_dynamic_decomposition` | Dynamic Adaptive Decomposition & Multi-Request Messages | Exploring code you don't know | `asset_d1_t4_l1_decomp_walkthrough` (`scenario_walkthrough`) |
| **1.4.1 Step 4** (`topic-1-4-lesson-1`) | `beat_4_when_to_add_subagents` | Combining Outer Determinism With Scoped Parallel Subagents | Several jobs at once | `asset_d1_t4_l1_pattern_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t4_l1_simplicity_check` | `concept_check` | Quick Check: Reading the Test Results | 1.4.1 Step 1 |
| `asset_d1_t4_l1_decomp_walkthrough` | `scenario_walkthrough` | Walkthrough: Two Jobs at the Tidewater Museum | 1.4.1 Step 2, 1.4.1 Step 3 |
| `asset_d1_t4_l1_pattern_check` | `concept_check` | Quick Check: Twelve Countries, One Policy | 1.4.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d1_t4_l1_quiz_1` (1.4.1 Q1), `asset_d1_t4_l1_quiz_2` (1.4.1 Q2), `asset_d1_t4_l1_quiz_3` (1.4.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-1-4-end`** (4): `item_tt_d1_t4_end_01_v2`, `item_tt_d1_t4_end_02_v2`, `item_tt_d1_t4_end_05_v2`, `item_tt_d1_t4_end_07_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s1_07_v2`, `item_mk1_s2_07_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_08_v2`, `item_mk2_s3_06_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_08_v2`, `item_mk3_s2_06_v2`
- **`mock-exam-4`** (2): `item_mk4_s2_05_v2`, `item_mk4_s2_06_v2`

**Mock Exams — Secondary (1):**
- **`mock-exam-4`** (1): `item_mk4_s2_14_v2`

#### Coverage Notes & Flags

- Hands-on lab gap (non-blocking): Steps currently use 1 `scenario_walkthrough` + 2 `concept_check` widgets (`0` `what_if_lab` / `request_lab` / `simulation_lab` / `config_inspector` assets).

---

### Task Statement 1.7: Manage session state, resumption, and forking

- **Topics:** `topic-1-4` (Task Decomposition, Session Resume & Forking)
- **Exam Guide Scope (`syllabus.yaml`):** Resume named Claude Code sessions (--resume <session-name>) and Claude Agent SDK sessions by ID, fork independent exploration branches safely with fork_session without corrupting primary transcripts, inform resumed sessions about file changes, and start fresh with structured summaries when prior tool state is stale.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `4` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `8` primary / `0` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **1.4.2 Step 1** (`topic-1-4-lesson-2`) | `beat_1_session_id_persistence` | Capturing session_id & Linear Resumption | Pick up where you left off | `asset_d1_t4_l2_session_arch` (`scenario_walkthrough`) |
| **1.4.2 Step 2** (`topic-1-4-lesson-2`) | `beat_2_resume_vs_fresh_summary` | Resume, Refresh, Fork, or Start Fresh | Come back to an older session | `asset_d1_t4_l2_session_check` (`concept_check`) |
| **1.4.2 Step 3** (`topic-1-4-lesson-2`) | `beat_3_fork_session_branching` | Parallel Exploration With fork_session | Branch off from a conversation | `asset_d1_t4_l2_fork_lab` (`what_if_lab`) |
| **1.4.2 Step 4** (`topic-1-4-lesson-2`) | `beat_4_crash_and_stale_state_recovery` | Crash-Resilient Checkpoints & Idempotent Recovery | Restart after a crash | `asset_d1_t4_l2_checkpoint_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d1_t4_l2_session_arch` | `scenario_walkthrough` | Walkthrough: Sessions at Northstar Legal | 1.4.2 Step 1 |
| `asset_d1_t4_l2_session_check` | `concept_check` | Quick Check: Back From Lunch | 1.4.2 Step 2 |
| `asset_d1_t4_l2_fork_lab` | `what_if_lab` | Testing Monday's decision on Tuesday's code | 1.4.2 Step 3 |
| `asset_d1_t4_l2_checkpoint_check` | `concept_check` | Quick Check: A Crash in the Middle of a Group | 1.4.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d1_t4_l2_quiz_1` (1.4.2 Q1), `asset_d1_t4_l2_quiz_2` (1.4.2 Q2), `asset_d1_t4_l2_quiz_3` (1.4.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-1-4-end`** (4): `item_tt_d1_t4_end_03_v2`, `item_tt_d1_t4_end_04_v2`, `item_tt_d1_t4_end_06_v2`, `item_tt_d1_t4_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s1_08_v2`, `item_mk1_s2_08_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_09_v2`, `item_mk2_s3_07_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_09_v2`, `item_mk3_s2_07_v3`
- **`mock-exam-4`** (2): `item_mk4_s1_09_v2`, `item_mk4_s2_07_v2`

**Mock Exams — Secondary (0):**
_None_

---

## Domain 2: Tool Design & MCP Integration (18%)

### Task Statement 2.1: Design effective tool interfaces with clear descriptions and boundaries

- **Topics:** `topic-2-1` (Tool Interfaces, Descriptions & Scoped Distribution)
- **Exam Guide Scope (`syllabus.yaml`):** Write unambiguous tool names, boundary-clarifying descriptions, and strict JSON Schema parameter definitions so models select the intended tool reliably and avoid overlapping or vague interfaces.
- **Coverage Counts:** `2` Lesson(s) · `6` Teaching beat(s) · `5` unique Beat Widget(s) (`5` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `6` secondary · Mock Exams: `8` primary / `5` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **2.1.1 Step 1** *(Lab)* (`topic-2-1-lesson-1`) | `beat_1_boundary_descriptions` | Tool Descriptions as Primary Selection Signals | Descriptions tell Claude which tool to pick | `asset_d2_t1_l1_description_inspector` (`config_inspector`) |
| **2.1.1 Step 2** *(Lab)* (`topic-2-1-lesson-1`) | `beat_2_strict_input_schema` | Anthropic input_schema & Strict Parameter Contracts | Use input_schema so Claude sends valid data | `asset_d2_t1_l1_tool_schema_inspector` (`config_inspector`) |
| **2.1.1 Step 3** *(Lab)* (`topic-2-1-lesson-1`) | `beat_3_format_and_units` | Encoding Units, Patterns, Formats, and Constraints in Schemas | Put units, patterns, and enums in the schema | `asset_d2_t1_l1_tool_schema_inspector` (`config_inspector`) |
| **2.1.1 Step 4** *(Lab)* (`topic-2-1-lesson-1`) | `beat_4_granularity_and_consolidation` | Right-Sizing Tool Granularity: When to Merge vs Split | When to merge, split or rename tools | `asset_d2_t1_l1_tool_list_lab` (`what_if_lab`) |
| **2.1.2 Step 2** *(Lab)* (`topic-2-1-lesson-2`) | `beat_2_tool_choice_modes` | Comparing tool_choice: auto, any, tool, and none | Control when Claude calls tools with tool_choice | `asset_d2_t1_l2_tool_choice_lab` (`what_if_lab`) *(shared: 2.3, 2.1)* |
| **2.1.2 Step 4** *(Lab)* (`topic-2-1-lesson-2`) | `beat_4_thinking_compatibility` | Forced tool_choice and Manual Extended Thinking Compatibility | Manual and adaptive thinking with tool_choice | `asset_d2_t1_l2_tool_choice_sim` (`simulation_lab`) *(shared: 2.3, 2.1)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d2_t1_l1_description_inspector` | `config_inspector` | Tool Description Lab | 2.1.1 Step 1 |
| `asset_d2_t1_l1_tool_schema_inspector` | `config_inspector` | Tool Interface & JSON Schema Lab | 2.1.1 Step 2, 2.1.1 Step 3 |
| `asset_d2_t1_l1_tool_list_lab` | `what_if_lab` | Company blog editor's tool list | 2.1.1 Step 4 |
| `asset_d2_t1_l2_tool_choice_lab` | `what_if_lab` | Bike shop uploads and daily question | 2.1.2 Step 2 |
| `asset_d2_t1_l2_tool_choice_sim` | `simulation_lab` | tool_choice Dispatch & Thinking Compatibility Lab | 2.1.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d2_t1_l1_quiz_1` (2.1.1 Q1), `asset_d2_t1_l1_quiz_2` (2.1.1 Q2), `asset_d2_t1_l1_quiz_3` (2.1.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-2-1-end`** (4): `item_tt_d2_t1_end_01_v2`, `item_tt_d2_t1_end_02_v2`, `item_tt_d2_t1_end_03_v2`, `item_tt_d2_t1_end_04_v2`

**Topic Tests — Secondary (6):**
- **`tt-2-1-end`** (1): `item_tt_d2_t1_end_05_v2`
- **`tt-2-2-end`** (1): `item_tt_d2_t2_end_05_v2`
- **`tt-2-3-end`** (2): `item_tt_d2_t3_end_05_v2`, `item_tt_d2_t3_end_06_v2`
- **`tt-4-2-end`** (1): `item_tt_d4_t2_end_02_v2`
- **`tt-5-1-end`** (1): `item_tt_d5_t1_end_04_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s1_09_v2`, `item_mk1_s2_09_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_10_v3`, `item_mk2_s3_08_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_10_v2`, `item_mk3_s2_08_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_10_v2`, `item_mk4_s2_08_v3`

**Mock Exams — Secondary (5):**
- **`mock-exam-3`** (1): `item_mk3_s2_12_v2`
- **`mock-exam-4`** (4): `item_mk4_s1_08_v2`, `item_mk4_s1_13_v2`, `item_mk4_s4_06_v2`, `item_mk4_s4_11_v2`

---

### Task Statement 2.2: Implement structured error responses for MCP tools

- **Topics:** `topic-2-2` (Structured MCP Error Responses)
- **Exam Guide Scope (`syllabus.yaml`):** Return actionable structured error payloads using MCP isError flags, categorize transient vs non-retryable failures, and distinguish valid empty query results from execution errors.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `4` unique Beat Widget(s) (`4` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `6` primary / `2` secondary · Mock Exams: `10` primary / `6` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **2.2.1 Step 1** (`topic-2-2-lesson-1`) | `beat_1_protocol_vs_tool_errors` | MCP Tool Execution Errors (`isError: true`) vs Protocol Errors | Separate tool failures from protocol errors | `asset_d2_t2_l1_visible_failure_lab` (`what_if_lab`) |
| **2.2.1 Step 2** (`topic-2-2-lesson-1`) | `beat_2_structured_error_taxonomy` | Error Categories and `isRetryable` Metadata | Tell Claude why it failed and whether to retry | `asset_d2_t2_l1_error_fields_lab` (`what_if_lab`) |
| **2.2.1 Step 3** (`topic-2-2-lesson-1`) | `beat_3_empty_results_vs_failures` | Distinguishing Valid Empty Results from Tool Failures | Empty results are not errors—and vice versa | `asset_d2_t2_l1_owl_search_lab` (`what_if_lab`) |
| **2.2.1 Step 4** (`topic-2-2-lesson-1`) | `beat_4_actionable_recovery_and_escalation` | Actionable Non-Retryable Feedback and Partial-Success Reporting | Give clear feedback on blocks and partial runs | `asset_d2_t2_l1_partial_invites_lab` (`what_if_lab`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d2_t2_l1_visible_failure_lab` | `what_if_lab` | Music school timetable timeout | 2.2.1 Step 1 |
| `asset_d2_t2_l1_error_fields_lab` | `what_if_lab` | Instrument lending failures | 2.2.1 Step 2 |
| `asset_d2_t2_l1_owl_search_lab` | `what_if_lab` | Library owl search | 2.2.1 Step 3 |
| `asset_d2_t2_l1_partial_invites_lab` | `what_if_lab` | Concert invitations stopped halfway | 2.2.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d2_t2_l1_quiz_1` (2.2.1 Q1), `asset_d2_t2_l1_quiz_2` (2.2.1 Q2), `asset_d2_t2_l1_quiz_3` (2.2.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (6):**
- **`tt-2-2-end`** (6): `item_tt_d2_t2_end_01_v2`, `item_tt_d2_t2_end_02_v2`, `item_tt_d2_t2_end_03_v2`, `item_tt_d2_t2_end_04_v2`, `item_tt_d2_t2_end_05_v2`, `item_tt_d2_t2_end_06_v2`

**Topic Tests — Secondary (2):**
- **`tt-5-2-end`** (2): `item_tt_d5_t2_end_05_v2`, `item_tt_d5_t2_end_07_v2`

**Mock Exams — Primary (10):**
- **`mock-exam-1`** (3): `item_mk1_s1_10_v2`, `item_mk1_s1_11_v2`, `item_mk1_s2_10_v2`
- **`mock-exam-2`** (3): `item_mk2_s1_11_v2`, `item_mk2_s3_09_v2`, `item_mk2_s3_10_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_11_v2`, `item_mk3_s2_09_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_11_v2`, `item_mk4_s4_01_v2`

**Mock Exams — Secondary (6):**
- **`mock-exam-1`** (1): `item_mk1_s2_13_v3`
- **`mock-exam-2`** (1): `item_mk2_s1_15_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_02_v2`, `item_mk3_s1_14_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_01_v3`, `item_mk4_s4_12_v3`

---

### Task Statement 2.3: Distribute tools appropriately across agents and configure tool choice

- **Topics:** `topic-2-1` (Tool Interfaces, Descriptions & Scoped Distribution)
- **Exam Guide Scope (`syllabus.yaml`):** Assign minimal role-scoped tool sets per agent to prevent tool confusion and excess privilege, and configure tool_choice modes (auto, any, tool) to enforce structured invocation order when required.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `4` unique Beat Widget(s) (`2` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `3` secondary · Mock Exams: `10` primary / `12` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **2.1.2 Step 1** *(Lab)* (`topic-2-1-lesson-2`) | `beat_1_scoped_tool_budgets` | Minimal Role-Scoped Tool Sets per Agent | Give each agent a small, role-focused tool list | `asset_d2_t1_l2_scoped_tools_check` (`concept_check`) |
| **2.1.2 Step 2** *(Lab)* (`topic-2-1-lesson-2`) | `beat_2_tool_choice_modes` | Comparing tool_choice: auto, any, tool, and none | Control when Claude calls tools with tool_choice | `asset_d2_t1_l2_tool_choice_lab` (`what_if_lab`) *(shared: 2.3, 2.1)* |
| **2.1.2 Step 3** *(Lab)* (`topic-2-1-lesson-2`) | `beat_3_forced_first_step_sequencing` | Forcing the Specific Turn That Needs a Tool | Force only the turn that needs a specific tool | `asset_d2_t1_l2_concept_check` (`concept_check`) |
| **2.1.2 Step 4** *(Lab)* (`topic-2-1-lesson-2`) | `beat_4_thinking_compatibility` | Forced tool_choice and Manual Extended Thinking Compatibility | Manual and adaptive thinking with tool_choice | `asset_d2_t1_l2_tool_choice_sim` (`simulation_lab`) *(shared: 2.3, 2.1)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d2_t1_l2_scoped_tools_check` | `concept_check` | Quick check: Scoping Tools by Agent Role | 2.1.2 Step 1 |
| `asset_d2_t1_l2_tool_choice_lab` | `what_if_lab` | Bike shop uploads and daily question | 2.1.2 Step 2 |
| `asset_d2_t1_l2_concept_check` | `concept_check` | Quick check: Forcing a Specific Turn in a Loop | 2.1.2 Step 3 |
| `asset_d2_t1_l2_tool_choice_sim` | `simulation_lab` | tool_choice Dispatch & Thinking Compatibility Lab | 2.1.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d2_t1_l2_quiz_1` (2.1.2 Q1), `asset_d2_t1_l2_quiz_2` (2.1.2 Q2), `asset_d2_t1_l2_quiz_3` (2.1.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-2-1-end`** (4): `item_tt_d2_t1_end_05_v2`, `item_tt_d2_t1_end_06_v2`, `item_tt_d2_t1_end_07_v2`, `item_tt_d2_t1_end_08_v2`

**Topic Tests — Secondary (3):**
- **`tt-2-1-end`** (1): `item_tt_d2_t1_end_03_v2`
- **`tt-4-2-mid`** (1): `item_tt_d4_t2_mid_04_v2`
- **`tt-5-1-end`** (1): `item_tt_d5_t1_end_01_v2`

**Mock Exams — Primary (10):**
- **`mock-exam-1`** (3): `item_mk1_s1_12_v3`, `item_mk1_s2_11_v2`, `item_mk1_s4_01_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_12_v2`, `item_mk2_s4_01_v3`
- **`mock-exam-3`** (2): `item_mk3_s1_12_v3`, `item_mk3_s2_10_v3`
- **`mock-exam-4`** (3): `item_mk4_s1_12_v3`, `item_mk4_s2_09_v2`, `item_mk4_s4_02_v2`

**Mock Exams — Secondary (12):**
- **`mock-exam-1`** (2): `item_mk1_s2_02_v2`, `item_mk1_s4_12_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_02_v2`, `item_mk2_s3_02_v2`
- **`mock-exam-3`** (3): `item_mk3_s1_03_v2`, `item_mk3_s2_02_v2`, `item_mk3_s2_08_v2`
- **`mock-exam-4`** (5): `item_mk4_s1_03_v2`, `item_mk4_s1_10_v2`, `item_mk4_s2_02_v2`, `item_mk4_s2_08_v3`, `item_mk4_s2_13_v2`

---

### Task Statement 2.4: Integrate MCP servers into Claude Code and agent workflows

- **Topics:** `topic-2-3` (MCP Server Integration, Scoping & Resources)
- **Exam Guide Scope (`syllabus.yaml`):** Configure project-scoped (.mcp.json) and user-scoped (~/.claude.json) MCP servers with safe environment variable expansion, and choose appropriately between read-only MCP Resources and executable MCP Tools.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `5` unique Beat Widget(s) (`1` hands-on lab/inspector) · `6` Lesson Quiz check(s) · Topic Tests: `8` primary / `0` secondary · Mock Exams: `9` primary / `0` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **2.3.1 Step 1** *(Lab)* (`topic-2-3-lesson-1`) | `beat_1_project_vs_user_scoping` | Project `.mcp.json` vs User `~/.claude.json` Scoping | Choose .mcp.json or ~/.claude.json by scope | `asset_d2_t3_l1_concept_check` (`concept_check`) |
| **2.3.1 Step 2** *(Lab)* (`topic-2-3-lesson-1`) | `beat_2_env_var_expansion` | Safe Credential Expansion with `${ENV_VAR}` and `${ENV_VAR:-default}` | Keep secrets out of .mcp.json with ${VAR} | `asset_d2_t3_l1_mcp_config_inspector` (`config_inspector`) |
| **2.3.1 Step 3** *(Lab)* (`topic-2-3-lesson-1`) | `beat_3_transport_declarations` | Configuring Local `stdio` vs Remote `http` Transports | Pick one clean transport per MCP server | `asset_d2_t3_l1_mcp_config_inspector` (`config_inspector`) |
| **2.3.1 Step 4** *(Lab)* (`topic-2-3-lesson-1`) | `beat_4_existing_vs_custom_servers` | Multi-Server Discovery, Tool Hygiene & Community vs Custom MCP Servers | Use trusted servers and keep the list lean | `asset_d2_t3_l1_server_choice_check` (`concept_check`) |
| **2.3.2 Step 1** (`topic-2-3-lesson-2`) | `beat_1_resources_vs_tools` | Read-Only MCP Resources vs Executable MCP Tools | Resources share read-only context; tools take actions | `asset_d2_t3_l2_mcp_primitives_diagram` (`scenario_walkthrough`) |
| **2.3.2 Step 2** (`topic-2-3-lesson-2`) | `beat_2_discovery_and_read_flow` | Static Discovery (`resources/list`) and Direct Reads (`resources/read`) | List lightweight URIs first, read content on demand | `asset_d2_t3_l2_mcp_primitives_diagram` (`scenario_walkthrough`) |
| **2.3.2 Step 3** (`topic-2-3-lesson-2`) | `beat_3_resource_templates` | Parameterized Access with `resources/templates/list` | Use URI templates when a catalog is huge | `asset_d2_t3_l2_mcp_primitives_diagram` (`scenario_walkthrough`) |
| **2.3.2 Step 4** (`topic-2-3-lesson-2`) | `beat_4_combining_resources_and_tools` | Pairing Resources and Tools in Production Agents | Pair Resources for lookup with Tools for execution | `asset_d2_t3_l2_concept_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d2_t3_l1_concept_check` | `concept_check` | Quick check: A Server on Trial | 2.3.1 Step 1 |
| `asset_d2_t3_l1_mcp_config_inspector` | `config_inspector` | MCP Server Configuration Inspector | 2.3.1 Step 2, 2.3.1 Step 3 |
| `asset_d2_t3_l1_server_choice_check` | `concept_check` | Quick check: Existing vs Custom MCP Servers | 2.3.1 Step 4 |
| `asset_d2_t3_l2_mcp_primitives_diagram` | `scenario_walkthrough` | Hiking Club MCP Server: Resources vs Tools Walkthrough | 2.3.2 Step 1, 2.3.2 Step 2, 2.3.2 Step 3 |
| `asset_d2_t3_l2_concept_check` | `concept_check` | Quick check: Care Guides in Two Apps | 2.3.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (6):** `asset_d2_t3_l1_quiz_1` (2.3.1 Q1), `asset_d2_t3_l1_quiz_2` (2.3.1 Q2), `asset_d2_t3_l1_quiz_3` (2.3.1 Q3), `asset_d2_t3_l2_quiz_1` (2.3.2 Q1), `asset_d2_t3_l2_quiz_2` (2.3.2 Q2), `asset_d2_t3_l2_quiz_3` (2.3.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (8):**
- **`tt-2-3-end`** (8): `item_tt_d2_t3_end_01_v2`, `item_tt_d2_t3_end_02_v2`, `item_tt_d2_t3_end_03_v2`, `item_tt_d2_t3_end_04_v2`, `item_tt_d2_t3_end_05_v2`, `item_tt_d2_t3_end_06_v2`, `item_tt_d2_t3_end_07_v2`, `item_tt_d2_t3_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (9):**
- **`mock-exam-1`** (2): `item_mk1_s1_13_v2`, `item_mk1_s2_12_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_13_v2`, `item_mk2_s3_11_v2`
- **`mock-exam-3`** (3): `item_mk3_s2_11_v2`, `item_mk3_s2_12_v2`, `item_mk3_s3_02_v3`
- **`mock-exam-4`** (2): `item_mk4_s1_13_v2`, `item_mk4_s2_10_v2`

**Mock Exams — Secondary (0):**
_None_

#### Coverage Notes & Flags

- Resolved during `#183`: `item_mk3_s3_02_v3` (`mock-exam-3`) originally flagged thin coverage on Lesson `2.3.1` Teaching beat 4 (`beat_4_existing_vs_custom_servers`); Lesson `2.3.1` Teaching beat 4 was updated in Spec 4 to cover the full Task Statement `2.4` scope.

---

### Task Statement 2.5: Select and apply built-in tools effectively

- **Topics:** `topic-2-4` (Built-In Tools & Incremental Codebase Navigation)
- **Exam Guide Scope (`syllabus.yaml`):** Use Claude Code built-in tools (Glob, Grep, Read, Edit, Write, Bash) for incremental, low-noise codebase navigation, wrapper-module export tracing, targeted Edit modifications, and full-file Read + Write fallback when Edit lacks a unique anchor.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`2` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `6` primary / `0` secondary · Mock Exams: `7` primary / `5` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **2.4.1 Step 1** (`topic-2-4-lesson-1`) | `beat_1_glob_vs_grep` | `Glob` for File Path Patterns vs `Grep` for Content Search | Use Glob for file names, Grep for file contents | `asset_d2_t4_l1_nav_walkthrough` (`scenario_walkthrough`) |
| **2.4.1 Step 2** (`topic-2-4-lesson-1`) | `beat_2_incremental_read` | Incremental `Read` with Targeted Slices Over Whole-Repo Dumps | Read small line ranges, not whole giant files | `asset_d2_t4_l1_follow_name_lab` (`what_if_lab`) |
| **2.4.1 Step 3** (`topic-2-4-lesson-1`) | `beat_3_edit_vs_write` | Targeted `Edit` Replacements vs Full-File `Write` and Recovery | Use Edit for small fixes; add context if it repeats | `asset_d2_t4_l1_cafe_hours_lab` (`what_if_lab`) |
| **2.4.1 Step 4** (`topic-2-4-lesson-1`) | `beat_4_scoped_bash` | Reserving `Bash` for Execution, Tests, and Git Operations | Save Bash for running tests, builds, and git | `asset_d2_t4_l1_nav_walkthrough` (`scenario_walkthrough`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d2_t4_l1_nav_walkthrough` | `scenario_walkthrough` | Incremental Codebase Debugging Walkthrough (900-File Monorepo) | 2.4.1 Step 1, 2.4.1 Step 4 |
| `asset_d2_t4_l1_follow_name_lab` | `what_if_lab` | Follow a function through a booking site | 2.4.1 Step 2 |
| `asset_d2_t4_l1_cafe_hours_lab` | `what_if_lab` | Update a café's closing time | 2.4.1 Step 3 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d2_t4_l1_quiz_1` (2.4.1 Q1), `asset_d2_t4_l1_quiz_2` (2.4.1 Q2), `asset_d2_t4_l1_quiz_3` (2.4.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (6):**
- **`tt-2-4-end`** (6): `item_tt_d2_t4_end_01_v2`, `item_tt_d2_t4_end_02_v2`, `item_tt_d2_t4_end_03_v2`, `item_tt_d2_t4_end_04_v2`, `item_tt_d2_t4_end_05_v2`, `item_tt_d2_t4_end_06_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (7):**
- **`mock-exam-1`** (1): `item_mk1_s4_02_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_01_v2`, `item_mk2_s3_12_v2`
- **`mock-exam-3`** (2): `item_mk3_s2_13_v3`, `item_mk3_s3_01_v2`
- **`mock-exam-4`** (2): `item_mk4_s2_11_v3`, `item_mk4_s2_12_v2`

**Mock Exams — Secondary (5):**
- **`mock-exam-2`** (2): `item_mk2_s2_13_v3`, `item_mk2_s3_15_v2`
- **`mock-exam-3`** (1): `item_mk3_s3_15_v2`
- **`mock-exam-4`** (2): `item_mk4_s2_01_v3`, `item_mk4_s2_15_v2`

---

## Domain 3: Claude Code Configuration & Workflows (20%)

### Task Statement 3.1: Configure CLAUDE.md files with appropriate hierarchy, scoping, and modular organization *(v1.2 addition)*

- **Topics:** `topic-3-1` (CLAUDE.md, Path Rules & Enforced Config)
- **Exam Guide Scope (`syllabus.yaml`):** Organize user, project, and directory-level CLAUDE.md files with @import modularity, and enforce mandatory team guardrails deterministically through settings.json allow/ask/deny permission precedence and command hooks (exit code 2).
- **Coverage Counts:** `3` Lesson(s) · `12` Teaching beat(s) · `10` unique Beat Widget(s) (`6` hands-on lab/inspector) · `8` Lesson Quiz check(s) · Topic Tests: `9` primary / `4` secondary · Mock Exams: `9` primary / `8` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.1.1 Step 1** (`topic-3-1-lesson-1`) | `beat_1_memory_scopes` | User, Project, Local & Subdirectory Memory Scopes | Put each note in the right file | `asset_d3_t1_l1_claude_md_check` (`concept_check`) |
| **3.1.1 Step 2** (`topic-3-1-lesson-1`) | `beat_2_loading_and_specificity` | Startup Loading, Lazy Subdirectories & /memory Inspection | When each CLAUDE.md loads | `asset_d3_t1_l1_notes_loaded_lab` (`what_if_lab`) |
| **3.1.1 Step 3** (`topic-3-1-lesson-1`) | `beat_3_at_import_modularity` | Modularizing Memory with Relative @import Directives | Split big guides with local @imports | `asset_d3_t1_l1_claude_md_inspector` (`config_inspector`) |
| **3.1.1 Step 4** (`topic-3-1-lesson-1`) | `beat_4_actionable_vs_advisory` | Concrete Verifiable Instructions vs. Hard Security Gates | Guidance or a hard limit? | `asset_d3_t1_l1_claude_md_inspector` (`config_inspector`) |
| **3.1.3 Step 1** (`topic-3-1-lesson-3`) | `beat_1_advisory_vs_enforced` | Why Advisory CLAUDE.md Cannot Enforce Hard Boundaries | Move hard rules out of CLAUDE.md | `asset_d3_t1_l3_rule_place_lab` (`what_if_lab`) |
| **3.1.3 Step 2** (`topic-3-1-lesson-3`) | `beat_2_settings_tiers` | Settings Scope Precedence Hierarchy | Which settings file wins? | `asset_d3_t1_l3_tiers_check` (`concept_check`) |
| **3.1.3 Step 3** (`topic-3-1-lesson-3`) | `beat_3_deny_ask_allow_precedence` | Deterministic deny > ask > allow Evaluation | How deny, ask, and allow combine | `asset_d3_t1_l3_settings_hooks_inspector` (`config_inspector`) |
| **3.1.3 Step 4** (`topic-3-1-lesson-3`) | `beat_4_command_hooks_exit_2` | Command Hooks & Exit Code 2 Blocking Semantics | Block a call with a hook script | `asset_d3_t1_l3_enforced_config_check` (`concept_check`) |
| **3.2.2 Step 1** *(Lab)* (`topic-3-2-lesson-2`) | `beat_1_refactor_root_claude_md` | Refactor Root CLAUDE.md with @import Modularity | Clean up the root CLAUDE.md | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 2** *(Lab)* (`topic-3-2-lesson-2`) | `beat_2_extract_path_rules` | Scope Database & Ledger Rules via .claude/rules/ | Scope SQL rules to matching paths | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 3** *(Lab)* (`topic-3-2-lesson-2`) | `beat_3_enforce_settings_and_hooks` | Lock Down Tool Boundaries in .claude/settings.json | Lock down permissions and hooks | `asset_d3_t2_l2_permissions_lab` (`what_if_lab`) *(shared: 3.1, 3.2)* |
| **3.2.2 Step 4** *(Lab)* (`topic-3-2-lesson-2`) | `beat_4_pair_forked_audit_skill` | Complete the Workspace with a Forked SKILL.md Audit | Put each job in its own config file | `asset_d3_t2_l2_ex2_lab_check` (`concept_check`) *(shared: 3.2, 3.1, 3.3)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t1_l1_claude_md_check` | `concept_check` | Quick check: CLAUDE.md Scope Placement | 3.1.1 Step 1 |
| `asset_d3_t1_l1_notes_loaded_lab` | `what_if_lab` | Which notes are loaded | 3.1.1 Step 2 |
| `asset_d3_t1_l1_claude_md_inspector` | `config_inspector` | Inspect and Repair a Monorepo CLAUDE.md | 3.1.1 Step 3, 3.1.1 Step 4 |
| `asset_d3_t1_l3_rule_place_lab` | `what_if_lab` | Instruction, permission rule, or hook | 3.1.3 Step 1 |
| `asset_d3_t1_l3_tiers_check` | `concept_check` | Quick check: Settings precedence order | 3.1.3 Step 2 |
| `asset_d3_t1_l3_settings_hooks_inspector` | `config_inspector` | Repair QuarryDB's Shared Settings | 3.1.3 Step 3 |
| `asset_d3_t1_l3_enforced_config_check` | `concept_check` | Quick check: Two guards on a subtitle database | 3.1.3 Step 4 |
| `asset_d3_t2_l2_ex2_workspace_inspector` | `config_inspector` | Meridian Ledger Modular Workspace | 3.2.2 Step 1, 3.2.2 Step 2 |
| `asset_d3_t2_l2_permissions_lab` | `what_if_lab` | Try to break the settings | 3.2.2 Step 3 |
| `asset_d3_t2_l2_ex2_lab_check` | `concept_check` | Spot the Bug: An Audit That Comes Back Empty | 3.2.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (8):** `asset_d3_t1_l1_quiz_1` (3.1.1 Q1), `asset_d3_t1_l1_quiz_2` (3.1.1 Q2), `asset_d3_t1_l1_quiz_3` (3.1.1 Q3), `asset_d3_t1_l3_quiz_1` (3.1.3 Q1), `asset_d3_t1_l3_quiz_2` (3.1.3 Q2), `asset_d3_t1_l3_quiz_3` (3.1.3 Q3), `asset_d3_t2_l2_quiz_2` (3.2.2 Q2), `asset_d3_t2_l2_quiz_3` (3.2.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (9):**
- **`tt-3-1-end`** (6): `item_tt_d3_t1_end_01_v2`, `item_tt_d3_t1_end_02_v2`, `item_tt_d3_t1_end_03_v2`, `item_tt_d3_t1_end_04_v2`, `item_tt_d3_t1_end_05_v2`, `item_tt_d3_t1_end_08_v2`
- **`tt-3-1-mid`** (3): `item_tt_d3_t1_mid_01_v2`, `item_tt_d3_t1_mid_02_v2`, `item_tt_d3_t1_mid_03_v2`

**Topic Tests — Secondary (4):**
- **`tt-2-4-end`** (1): `item_tt_d2_t4_end_05_v2`
- **`tt-3-1-end`** (1): `item_tt_d3_t1_end_06_v2`
- **`tt-3-1-mid`** (2): `item_tt_d3_t1_mid_05_v2`, `item_tt_d3_t1_mid_06_v3`

**Mock Exams — Primary (9):**
- **`mock-exam-1`** (2): `item_mk1_s3_01_v2`, `item_mk1_s3_02_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_02_v2`, `item_mk2_s3_13_v2`
- **`mock-exam-3`** (3): `item_mk3_s2_14_v2`, `item_mk3_s3_03_v2`, `item_mk3_s4_03_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_01_v2`, `item_mk4_s3_02_v2`

**Mock Exams — Secondary (8):**
- **`mock-exam-1`** (1): `item_mk1_s3_06_v2`
- **`mock-exam-2`** (1): `item_mk2_s2_05_v2`
- **`mock-exam-3`** (2): `item_mk3_s2_11_v2`, `item_mk3_s3_06_v2`
- **`mock-exam-4`** (4): `item_mk4_s2_04_v2`, `item_mk4_s2_10_v2`, `item_mk4_s3_03_v2`, `item_mk4_s3_04_v2`

---

### Task Statement 3.2: Create and configure custom slash commands and skills

- **Topics:** `topic-3-2` (Custom Slash Commands & Agent Skills)
- **Exam Guide Scope (`syllabus.yaml`):** Author reusable project and personal slash commands and modular SKILL.md Agent Skills using YAML frontmatter, context: fork isolation, allowed-tools scoping, and argument-hint prompts.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `6` unique Beat Widget(s) (`3` hands-on lab/inspector) · `4` Lesson Quiz check(s) · Topic Tests: `8` primary / `0` secondary · Mock Exams: `8` primary / `0` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.2.1 Step 1** (`topic-3-2-lesson-1`) | `beat_1_commands_vs_skills` | Slash Commands vs. Modular SKILL.md Agent Skills | Slash commands and skills | `asset_d3_t2_l1_skill_fork_diagram` (`scenario_walkthrough`) |
| **3.2.1 Step 2** (`topic-3-2-lesson-1`) | `beat_2_project_vs_personal_scope` | Project vs. Personal Sharing Scope | Where team and personal skills live | `asset_d3_t2_l1_team_menu_lab` (`what_if_lab`) |
| **3.2.1 Step 3** (`topic-3-2-lesson-1`) | `beat_3_context_fork_isolation` | Isolating Noisy Workflows with context: fork | Run a skill in its own context | `asset_d3_t2_l1_skill_fork_diagram` (`scenario_walkthrough`) |
| **3.2.1 Step 4** (`topic-3-2-lesson-1`) | `beat_4_allowed_tools_and_invocation` | Scoping Tools, Invocation Control & Non-Colliding Descriptions | Control tool access and who starts a skill | `asset_d3_t2_l1_skills_check` (`concept_check`) |
| **3.2.2 Step 1** *(Lab)* (`topic-3-2-lesson-2`) | `beat_1_refactor_root_claude_md` | Refactor Root CLAUDE.md with @import Modularity | Clean up the root CLAUDE.md | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 2** *(Lab)* (`topic-3-2-lesson-2`) | `beat_2_extract_path_rules` | Scope Database & Ledger Rules via .claude/rules/ | Scope SQL rules to matching paths | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 3** *(Lab)* (`topic-3-2-lesson-2`) | `beat_3_enforce_settings_and_hooks` | Lock Down Tool Boundaries in .claude/settings.json | Lock down permissions and hooks | `asset_d3_t2_l2_permissions_lab` (`what_if_lab`) *(shared: 3.1, 3.2)* |
| **3.2.2 Step 4** *(Lab)* (`topic-3-2-lesson-2`) | `beat_4_pair_forked_audit_skill` | Complete the Workspace with a Forked SKILL.md Audit | Put each job in its own config file | `asset_d3_t2_l2_ex2_lab_check` (`concept_check`) *(shared: 3.2, 3.1, 3.3)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t2_l1_skill_fork_diagram` | `scenario_walkthrough` | Decision Walkthrough: Improving Harborline Freight's /port-check Skill | 3.2.1 Step 1, 3.2.1 Step 3 |
| `asset_d3_t2_l1_team_menu_lab` | `what_if_lab` | A command for the team | 3.2.1 Step 2 |
| `asset_d3_t2_l1_skills_check` | `concept_check` | Spot the Bug: Saltmarsh Kitchen's Lint Skill | 3.2.1 Step 4 |
| `asset_d3_t2_l2_ex2_workspace_inspector` | `config_inspector` | Meridian Ledger Modular Workspace | 3.2.2 Step 1, 3.2.2 Step 2 |
| `asset_d3_t2_l2_permissions_lab` | `what_if_lab` | Try to break the settings | 3.2.2 Step 3 |
| `asset_d3_t2_l2_ex2_lab_check` | `concept_check` | Spot the Bug: An Audit That Comes Back Empty | 3.2.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (4):** `asset_d3_t2_l1_quiz_1` (3.2.1 Q1), `asset_d3_t2_l1_quiz_2` (3.2.1 Q2), `asset_d3_t2_l1_quiz_3` (3.2.1 Q3), `asset_d3_t2_l2_quiz_3` (3.2.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (8):**
- **`tt-3-2-end`** (8): `item_tt_d3_t2_end_01_v2`, `item_tt_d3_t2_end_02_v2`, `item_tt_d3_t2_end_03_v2`, `item_tt_d3_t2_end_04_v2`, `item_tt_d3_t2_end_05_v2`, `item_tt_d3_t2_end_06_v2`, `item_tt_d3_t2_end_07_v2`, `item_tt_d3_t2_end_08_v3`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_03_v2`, `item_mk1_s3_04_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_03_v2`, `item_mk2_s3_14_v2`
- **`mock-exam-3`** (2): `item_mk3_s2_15_v2`, `item_mk3_s3_04_v3`
- **`mock-exam-4`** (2): `item_mk4_s2_13_v2`, `item_mk4_s3_03_v2`

**Mock Exams — Secondary (0):**
_None_

---

### Task Statement 3.3: Apply path-specific rules for conditional convention loading

- **Topics:** `topic-3-1` (CLAUDE.md, Path Rules & Enforced Config)
- **Exam Guide Scope (`syllabus.yaml`):** Define modular .claude/rules/ markdown files with YAML glob frontmatter so domain-specific standards load automatically only when editing matching paths.
- **Coverage Counts:** `2` Lesson(s) · `7` Teaching beat(s) · `6` unique Beat Widget(s) (`4` hands-on lab/inspector) · `5` Lesson Quiz check(s) · Topic Tests: `5` primary / `3` secondary · Mock Exams: `8` primary / `2` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.1.2 Step 1** (`topic-3-1-lesson-2`) | `beat_1_conditional_context` | Conditional Context Loading with .claude/rules/ | Load rules only when files match | `asset_d3_t1_l2_split_file_lab` (`what_if_lab`) |
| **3.1.2 Step 2** (`topic-3-1-lesson-2`) | `beat_2_yaml_paths_frontmatter` | Exact YAML Frontmatter Syntax (`paths:` vs. `globs:`) | Write valid rule frontmatter | `asset_d3_t1_l2_header_match_lab` (`what_if_lab`) |
| **3.1.2 Step 3** (`topic-3-1-lesson-2`) | `beat_3_glob_precision` | Writing Accurate, Portable Relative Globs | Write narrow globs with * and ** | `asset_d3_t1_l2_rules_md_inspector` (`config_inspector`) |
| **3.1.2 Step 4** (`topic-3-1-lesson-2`) | `beat_4_rules_vs_nested_claudemd` | Choosing .claude/rules/ vs. Subdirectory CLAUDE.md | One rule file or a folder CLAUDE.md? | `asset_d3_t1_l2_scope_choice_check` (`concept_check`) |
| **3.2.2 Step 1** *(Lab)* (`topic-3-2-lesson-2`) | `beat_1_refactor_root_claude_md` | Refactor Root CLAUDE.md with @import Modularity | Clean up the root CLAUDE.md | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 2** *(Lab)* (`topic-3-2-lesson-2`) | `beat_2_extract_path_rules` | Scope Database & Ledger Rules via .claude/rules/ | Scope SQL rules to matching paths | `asset_d3_t2_l2_ex2_workspace_inspector` (`config_inspector`) *(shared: 3.2, 3.1, 3.3)* |
| **3.2.2 Step 4** *(Lab)* (`topic-3-2-lesson-2`) | `beat_4_pair_forked_audit_skill` | Complete the Workspace with a Forked SKILL.md Audit | Put each job in its own config file | `asset_d3_t2_l2_ex2_lab_check` (`concept_check`) *(shared: 3.2, 3.1, 3.3)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t1_l2_split_file_lab` | `what_if_lab` | Split a 230-line CLAUDE.md | 3.1.2 Step 1 |
| `asset_d3_t1_l2_header_match_lab` | `what_if_lab` | What a rule header matches | 3.1.2 Step 2 |
| `asset_d3_t1_l2_rules_md_inspector` | `config_inspector` | Debug Path-Specific .claude/rules/ Files | 3.1.2 Step 3 |
| `asset_d3_t1_l2_scope_choice_check` | `concept_check` | Quick Check: Where the Safety Checklist Goes | 3.1.2 Step 4 |
| `asset_d3_t2_l2_ex2_workspace_inspector` | `config_inspector` | Meridian Ledger Modular Workspace | 3.2.2 Step 1, 3.2.2 Step 2 |
| `asset_d3_t2_l2_ex2_lab_check` | `concept_check` | Spot the Bug: An Audit That Comes Back Empty | 3.2.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (5):** `asset_d3_t1_l2_quiz_1` (3.1.2 Q1), `asset_d3_t1_l2_quiz_2` (3.1.2 Q2), `asset_d3_t1_l2_quiz_3` (3.1.2 Q3), `asset_d3_t2_l2_quiz_1` (3.2.2 Q1), `asset_d3_t2_l2_quiz_3` (3.2.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (5):**
- **`tt-3-1-end`** (2): `item_tt_d3_t1_end_06_v2`, `item_tt_d3_t1_end_07_v2`
- **`tt-3-1-mid`** (3): `item_tt_d3_t1_mid_04_v2`, `item_tt_d3_t1_mid_05_v2`, `item_tt_d3_t1_mid_06_v3`

**Topic Tests — Secondary (3):**
- **`tt-3-1-mid`** (1): `item_tt_d3_t1_mid_02_v2`
- **`tt-3-2-end`** (1): `item_tt_d3_t2_end_07_v2`
- **`tt-5-1-end`** (1): `item_tt_d5_t1_end_02_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_05_v2`, `item_mk1_s3_06_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_04_v2`, `item_mk2_s2_05_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_05_v2`, `item_mk3_s3_06_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_04_v2`, `item_mk4_s3_05_v2`

**Mock Exams — Secondary (2):**
- **`mock-exam-4`** (2): `item_mk4_s3_01_v2`, `item_mk4_s3_14_v2`

---

### Task Statement 3.4: Determine when to use Plan Mode versus direct execution

- **Topics:** `topic-3-3` (Plan Mode, Direct Execution & Iterative Refinement)
- **Exam Guide Scope (`syllabus.yaml`):** Choose Plan Mode (blocking file-tool edits until approval) for architectural exploration, ambiguous multi-file changes, and risk assessment before committing edits, delegate verbose discovery to the Explore subagent to preserve main context, and use direct execution for narrow, well-specified tasks.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`0` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `1` secondary · Mock Exams: `7` primary / `3` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.3.1 Step 1** (`topic-3-3-lesson-1`) | `beat_1_plan_mode_readonly_boundary` | Plan-Before-Edit Boundary in Plan Mode | What Plan Mode does | `asset_d3_t3_l1_plan_mode_walkthrough` (`scenario_walkthrough`) |
| **3.3.1 Step 2** (`topic-3-3-lesson-1`) | `beat_2_when_to_plan` | High-Signal Triggers for Plan Mode & Explore Subagent | When to plan and when to delegate search | `asset_d3_t3_l1_plan_mode_check` (`concept_check`) |
| **3.3.1 Step 3** (`topic-3-3-lesson-1`) | `beat_3_when_to_execute_directly` | When Direct Execution Fits Best | Plan first or edit directly? | `asset_d3_t3_l1_direct_exec_check` (`concept_check`) |
| **3.3.1 Step 4** (`topic-3-3-lesson-1`) | `beat_4_challenging_and_executing_plan` | Challenging Plan Assumptions Before Execution | Check a draft plan | `asset_d3_t3_l1_plan_mode_walkthrough` (`scenario_walkthrough`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t3_l1_plan_mode_walkthrough` | `scenario_walkthrough` | Decision Walkthrough: One Line in Northstar Logistics' Delivery File | 3.3.1 Step 1, 3.3.1 Step 4 |
| `asset_d3_t3_l1_plan_mode_check` | `concept_check` | Quick Check: The Wrong Job for a Search Helper | 3.3.1 Step 2 |
| `asset_d3_t3_l1_direct_exec_check` | `concept_check` | Quick check: Judging a Borderline Change | 3.3.1 Step 3 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d3_t3_l1_quiz_1` (3.3.1 Q1), `asset_d3_t3_l1_quiz_2` (3.3.1 Q2), `asset_d3_t3_l1_quiz_3` (3.3.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-3-3-end`** (4): `item_tt_d3_t3_end_01_v2`, `item_tt_d3_t3_end_02_v2`, `item_tt_d3_t3_end_03_v2`, `item_tt_d3_t3_end_04_v2`

**Topic Tests — Secondary (1):**
- **`tt-3-3-end`** (1): `item_tt_d3_t3_end_08_v2`

**Mock Exams — Primary (7):**
- **`mock-exam-1`** (2): `item_mk1_s3_07_v2`, `item_mk1_s3_08_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_06_v2`, `item_mk2_s3_15_v2`
- **`mock-exam-3`** (1): `item_mk3_s3_07_v2`
- **`mock-exam-4`** (2): `item_mk4_s2_14_v2`, `item_mk4_s3_06_v2`

**Mock Exams — Secondary (3):**
- **`mock-exam-2`** (1): `item_mk2_s2_14_v3`
- **`mock-exam-4`** (2): `item_mk4_s2_06_v2`, `item_mk4_s3_07_v2`

#### Coverage Notes & Flags

- Hands-on lab gap (non-blocking): Steps currently use 1 `scenario_walkthrough` + 2 `concept_check` widgets (`0` `what_if_lab` / `request_lab` / `simulation_lab` / `config_inspector` assets).

---

### Task Statement 3.5: Apply iterative refinement techniques for progressive improvement

- **Topics:** `topic-3-3` (Plan Mode, Direct Execution & Iterative Refinement)
- **Exam Guide Scope (`syllabus.yaml`):** Guide Claude Code efficiently through concrete input/output examples, test-driven iteration, the interview pattern before implementing in unfamiliar domains, batching interacting issues in one message versus fixing independent issues sequentially, and timely course-correction when assumptions drift.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`0` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `8` primary / `2` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.3.2 Step 1** (`topic-3-3-lesson-2`) | `beat_1_concrete_io_examples` | Concrete I/O Examples & the Interview Pattern | Settle the details before coding | `asset_d3_t3_l2_refinement_walkthrough` (`scenario_walkthrough`) |
| **3.3.2 Step 2** (`topic-3-3-lesson-2`) | `beat_2_test_driven_loops` | Test-First Verification Loops | Work from tests | `asset_d3_t3_l2_tdd_loop_check` (`concept_check`) |
| **3.3.2 Step 3** (`topic-3-3-lesson-2`) | `beat_3_incremental_checkpoints` | Linked Bugs Together vs. Checked Feature Slices & Independent Fixes | Group work by how it connects | `asset_d3_t3_l2_refinement_check` (`concept_check`) |
| **3.3.2 Step 4** (`topic-3-3-lesson-2`) | `beat_4_early_course_correction` | Early Interruption, Rewind & Clean Context Resets | Stop, rewind, or /clear when Claude drifts | `asset_d3_t3_l2_refinement_walkthrough` (`scenario_walkthrough`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t3_l2_refinement_walkthrough` | `scenario_walkthrough` | Scenario Walkthrough: Bramble Commerce Invoice Importer | 3.3.2 Step 1, 3.3.2 Step 4 |
| `asset_d3_t3_l2_tdd_loop_check` | `concept_check` | Quick Check: Six Failing Tests | 3.3.2 Step 2 |
| `asset_d3_t3_l2_refinement_check` | `concept_check` | Quick Check: A Change That Won't Split | 3.3.2 Step 3 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d3_t3_l2_quiz_1` (3.3.2 Q1), `asset_d3_t3_l2_quiz_2` (3.3.2 Q2), `asset_d3_t3_l2_quiz_3` (3.3.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-3-3-end`** (4): `item_tt_d3_t3_end_05_v2`, `item_tt_d3_t3_end_06_v2`, `item_tt_d3_t3_end_07_v2`, `item_tt_d3_t3_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_09_v2`, `item_mk1_s3_10_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_07_v3`, `item_mk2_s2_08_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_08_v2`, `item_mk3_s4_04_v2`
- **`mock-exam-4`** (2): `item_mk4_s2_15_v2`, `item_mk4_s3_07_v2`

**Mock Exams — Secondary (2):**
- **`mock-exam-4`** (2): `item_mk4_s2_12_v2`, `item_mk4_s3_06_v2`

#### Coverage Notes & Flags

- Hands-on lab gap (non-blocking): Steps currently use 1 `scenario_walkthrough` + 2 `concept_check` widgets (`0` `what_if_lab` / `request_lab` / `simulation_lab` / `config_inspector` assets).

---

### Task Statement 3.6: Integrate Claude Code into CI/CD pipelines and automated code review *(v1.2 addition)*

- **Topics:** `topic-3-4` (Claude Code in CI/CD & Automated Review)
- **Exam Guide Scope (`syllabus.yaml`):** Run Claude Code headlessly in CI (-p, --output-format json, --json-schema, --max-turns, --max-budget-usd, --system-prompt/--append-system-prompt, explicit tool permissions) and configure repository CLAUDE.md and REVIEW.md guidelines with independent fresh-context PR reviewers.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `5` unique Beat Widget(s) (`2` hands-on lab/inspector) · `6` Lesson Quiz check(s) · Topic Tests: `8` primary / `0` secondary · Mock Exams: `8` primary / `8` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **3.4.1 Step 1** (`topic-3-4-lesson-1`) | `beat_1_headless_print_mode` | Non-Interactive Execution with `claude -p` | Run Claude without a terminal | `asset_d3_t4_l1_ci_pipeline_diagram` (`scenario_walkthrough`) |
| **3.4.1 Step 2** (`topic-3-4-lesson-1`) | `beat_2_structured_json_schema` | Deterministic CI Parsing via `--output-format json` & `--json-schema` | Let a script read the result | `asset_d3_t4_l1_ci_pipeline_diagram` (`scenario_walkthrough`) |
| **3.4.1 Step 3** (`topic-3-4-lesson-1`) | `beat_3_bounded_max_turns` | Bounding Autonomous CI Loops & Spend with `--max-turns` and `--max-budget-usd` | Set limits for unattended jobs | `asset_d3_t4_l1_ci_pipeline_diagram` (`scenario_walkthrough`) |
| **3.4.1 Step 4** (`topic-3-4-lesson-1`) | `beat_4_ci_tool_permissions` | Least-Privilege CI Tool Boundaries (`--allowedTools` & `--disallowedTools`) | Choose tools for a CI job | `asset_d3_t4_l1_headless_ci_check` (`concept_check`) |
| **3.4.2 Step 1** (`topic-3-4-lesson-2`) | `beat_1_review_md_purpose` | Separating REVIEW.md from CLAUDE.md | Keep review rules in REVIEW.md | `asset_d3_t4_l2_review_md_inspector` (`config_inspector`) |
| **3.4.2 Step 2** (`topic-3-4-lesson-2`) | `beat_2_severity_and_scope_boundaries` | Explicit Important vs. Nit Severity, Scope Boundaries & Merge Gates | Set severity tiers, scope, and merge gates | `asset_d3_t4_l2_review_rules_lab` (`what_if_lab`) |
| **3.4.2 Step 3** (`topic-3-4-lesson-2`) | `beat_3_false_positive_guardrails` | False-Positive Guardrails & Delegating Style to Linters | Cut false alarms in reviews | `asset_d3_t4_l2_review_md_inspector` (`config_inspector`) |
| **3.4.2 Step 4** (`topic-3-4-lesson-2`) | `beat_4_fresh_context_reviewer` | Independent Fresh-Context Reviewers, Repeat Reviews & Test Generation | What a new reviewer knows | `asset_d3_t4_l2_review_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d3_t4_l1_ci_pipeline_diagram` | `scenario_walkthrough` | Walkthrough: Harborline Docs' CI Checks | 3.4.1 Step 1, 3.4.1 Step 2, 3.4.1 Step 3 |
| `asset_d3_t4_l1_headless_ci_check` | `concept_check` | Quick check: Flags for a Read-Only CI Check | 3.4.1 Step 4 |
| `asset_d3_t4_l2_review_md_inspector` | `config_inspector` | Inspect and Repair REVIEW.md | 3.4.2 Step 1, 3.4.2 Step 3 |
| `asset_d3_t4_l2_review_rules_lab` | `what_if_lab` | From rules to a comment | 3.4.2 Step 2 |
| `asset_d3_t4_l2_review_check` | `concept_check` | Quick check: The Same Comment Twice | 3.4.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (6):** `asset_d3_t4_l1_quiz_1` (3.4.1 Q1), `asset_d3_t4_l1_quiz_2` (3.4.1 Q2), `asset_d3_t4_l1_quiz_3` (3.4.1 Q3), `asset_d3_t4_l2_quiz_1` (3.4.2 Q1), `asset_d3_t4_l2_quiz_2` (3.4.2 Q2), `asset_d3_t4_l2_quiz_3` (3.4.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (8):**
- **`tt-3-4-end`** (8): `item_tt_d3_t4_end_01_v2`, `item_tt_d3_t4_end_02_v2`, `item_tt_d3_t4_end_03_v2`, `item_tt_d3_t4_end_04_v2`, `item_tt_d3_t4_end_05_v2`, `item_tt_d3_t4_end_06_v2`, `item_tt_d3_t4_end_07_v2`, `item_tt_d3_t4_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_11_v2`, `item_mk1_s3_12_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_09_v2`, `item_mk2_s2_10_v2`
- **`mock-exam-3`** (2): `item_mk3_s4_01_v3`, `item_mk3_s4_02_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_08_v3`, `item_mk4_s3_09_v2`

**Mock Exams — Secondary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_13_v2`, `item_mk1_s3_14_v2`
- **`mock-exam-2`** (1): `item_mk2_s2_11_v2`
- **`mock-exam-3`** (2): `item_mk3_s4_05_v3`, `item_mk3_s4_12_v2`
- **`mock-exam-4`** (3): `item_mk4_s3_10_v2`, `item_mk4_s3_12_v2`, `item_mk4_s3_13_v2`

---

## Domain 4: Prompt Engineering & Structured Output (20%)

### Task Statement 4.1: Design prompts with explicit criteria to improve precision and reduce false positives

- **Topics:** `topic-4-1` (Explicit Criteria & Few-Shot Prompting)
- **Exam Guide Scope (`syllabus.yaml`):** Specify concrete decision rubrics, categorical severity definitions, explicit exclusions, and XML tag boundaries so models evaluate evidence consistently, and temporarily disable high false-positive categories while refining their criteria to protect developer trust.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`0` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `5` secondary · Mock Exams: `8` primary / `9` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.1.1 Step 1** (`topic-4-1-lesson-1`) | `beat_1_explicit_rubrics` | Concrete Rubrics & Tie-Breaking Rules Over Vague Adjectives | Spell out what counts as a problem | `asset_d4_t1_l1_criteria_walkthrough` (`scenario_walkthrough`) |
| **4.1.1 Step 2** (`topic-4-1-lesson-1`) | `beat_2_exclusions_false_positives` | Explicit Exclusions & Evidence Requirements | Keep nitpicks and guesses out of the report | `asset_d4_t1_l1_exclusions_check` (`concept_check`) |
| **4.1.1 Step 3** (`topic-4-1-lesson-1`) | `beat_3_xml_prompt_boundaries` | Separating Instructions, Data & Tagged Documents with XML | Fence off instructions from input data | `asset_d4_t1_l1_criteria_walkthrough` (`scenario_walkthrough`) |
| **4.1.1 Step 4** (`topic-4-1-lesson-1`) | `beat_4_precision_tradeoffs` | Calibrating Precision Across High-Volume Pipelines | When one noisy check ruins trust in the rest | `asset_d4_t1_l1_criteria_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t1_l1_criteria_walkthrough` | `scenario_walkthrough` | Harbor Street College's Page Checker | 4.1.1 Step 1, 4.1.1 Step 3 |
| `asset_d4_t1_l1_exclusions_check` | `concept_check` | Quick check: A Podcast Reviewer's Two Bad Habits | 4.1.1 Step 2 |
| `asset_d4_t1_l1_criteria_check` | `concept_check` | Quick check: Three Review Categories | 4.1.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d4_t1_l1_quiz_1` (4.1.1 Q1), `asset_d4_t1_l1_quiz_2` (4.1.1 Q2), `asset_d4_t1_l1_quiz_3` (4.1.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-4-1-end`** (4): `item_tt_d4_t1_end_01_v2`, `item_tt_d4_t1_end_02_v2`, `item_tt_d4_t1_end_03_v2`, `item_tt_d4_t1_end_04_v2`

**Topic Tests — Secondary (5):**
- **`tt-4-1-end`** (2): `item_tt_d4_t1_end_05_v2`, `item_tt_d4_t1_end_07_v2`
- **`tt-4-4-end`** (3): `item_tt_d4_t4_end_02_v2`, `item_tt_d4_t4_end_03_v2`, `item_tt_d4_t4_end_05_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_13_v2`, `item_mk1_s4_03_v2`
- **`mock-exam-2`** (2): `item_mk2_s4_02_v2`, `item_mk2_s4_03_v2`
- **`mock-exam-3`** (2): `item_mk3_s4_05_v3`, `item_mk3_s4_06_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_10_v2`, `item_mk4_s4_03_v2`

**Mock Exams — Secondary (9):**
- **`mock-exam-1`** (2): `item_mk1_s4_04_v3`, `item_mk1_s4_14_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_10_v2`, `item_mk2_s2_12_v2`
- **`mock-exam-3`** (3): `item_mk3_s1_15_v2`, `item_mk3_s3_09_v3`, `item_mk3_s4_07_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_11_v2`, `item_mk4_s4_04_v3`

#### Coverage Notes & Flags

- Hands-on lab gap (non-blocking): Steps currently use 1 `scenario_walkthrough` + 2 `concept_check` widgets (`0` `what_if_lab` / `request_lab` / `simulation_lab` / `config_inspector` assets).

---

### Task Statement 4.2: Apply few-shot prompting to improve output consistency and quality

- **Topics:** `topic-4-1` (Explicit Criteria & Few-Shot Prompting)
- **Exam Guide Scope (`syllabus.yaml`):** Curate targeted, realistic few-shot examples demonstrating tricky boundary cases, abstention behavior, and exact formatting to stabilize model classification and extraction quality.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`0` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `8` primary / `1` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.1.2 Step 1** (`topic-4-1-lesson-2`) | `beat_1_boundary_examples` | Curating Borderline Cases Over Trivial Happy Paths | Show Claude the gray areas | `asset_d4_t1_l2_fewshot_walkthrough` (`scenario_walkthrough`) |
| **4.1.2 Step 2** (`topic-4-1-lesson-2`) | `beat_2_abstention_examples` | Modeling Abstention & Non-Finding Outputs | Show Claude when to say nothing, and where to look | `asset_d4_t1_l2_fewshot_check` (`concept_check`) |
| **4.1.2 Step 3** (`topic-4-1-lesson-2`) | `beat_3_xml_example_structure` | Structuring Few-Shot Blocks with XML Tags | Separate examples and use fake IDs | `asset_d4_t1_l2_fewshot_walkthrough` (`scenario_walkthrough`) |
| **4.1.2 Step 4** (`topic-4-1-lesson-2`) | `beat_4_few_shot_scope_fit` | Matching Few-Shot Prompting to the Right Failure Mode | Use examples for judgment, not hard locks | `asset_d4_t1_l2_scope_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t1_l2_fewshot_walkthrough` | `scenario_walkthrough` | Tidewater Toy Library's Returns | 4.1.2 Step 1, 4.1.2 Step 3 |
| `asset_d4_t1_l2_fewshot_check` | `concept_check` | Quick check: Foxes That Go Missing | 4.1.2 Step 2 |
| `asset_d4_t1_l2_scope_check` | `concept_check` | Quick check: Two Faults at a Bike Shop | 4.1.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d4_t1_l2_quiz_1` (4.1.2 Q1), `asset_d4_t1_l2_quiz_2` (4.1.2 Q2), `asset_d4_t1_l2_quiz_3` (4.1.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-4-1-end`** (4): `item_tt_d4_t1_end_05_v2`, `item_tt_d4_t1_end_06_v2`, `item_tt_d4_t1_end_07_v2`, `item_tt_d4_t1_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s4_04_v3`, `item_mk1_s4_05_v3`
- **`mock-exam-2`** (2): `item_mk2_s4_04_v3`, `item_mk2_s4_05_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_09_v3`, `item_mk3_s4_07_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_11_v2`, `item_mk4_s4_04_v3`

**Mock Exams — Secondary (1):**
- **`mock-exam-2`** (1): `item_mk2_s4_12_v3`

#### Coverage Notes & Flags

- Hands-on lab gap (non-blocking): Steps currently use 1 `scenario_walkthrough` + 2 `concept_check` widgets (`0` `what_if_lab` / `request_lab` / `simulation_lab` / `config_inspector` assets).

---

### Task Statement 4.3: Enforce structured output using tool use and JSON schemas

- **Topics:** `topic-4-2` (Structured Output Schemas & Validation-Retry)
- **Exam Guide Scope (`syllabus.yaml`):** Constrain model responses to strict JSON Schemas and typed tool inputs, modeling nullable or unknown fields explicitly so the model reports missing data instead of fabricating values.
- **Coverage Counts:** `2` Lesson(s) · `7` Teaching beat(s) · `6` unique Beat Widget(s) (`5` hands-on lab/inspector, plus `1` Tutor on-demand simulator) · `5` Lesson Quiz check(s) · Topic Tests: `7` primary / `8` secondary · Mock Exams: `8` primary / `14` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.2.1 Step 1** (`topic-4-2-lesson-1`) | `beat_1_schema_vs_prose_json` | Schema Enforcement vs. Prose JSON Instructions | Enforce the JSON shape, don't just ask | `asset_d4_t2_l1_json_request` (`request_lab`) |
| **4.2.1 Step 2** (`topic-4-2-lesson-1`) | `beat_2_nullable_and_unknown_fields` | Preventing Fabrication with Nullable & Escape-Hatch Fields | Leave room for missing or unusual facts | `asset_d4_t2_l1_schema_check` (`concept_check`) |
| **4.2.1 Step 3** (`topic-4-2-lesson-1`) | `beat_3_tool_schema_anatomy` | Authoring Valid Anthropic Tool input_schema Contracts | Write valid Anthropic tool schemas | `asset_d4_t2_l1_schema_inspector` (`config_inspector`) |
| **4.2.1 Step 4** (`topic-4-2-lesson-1`) | `beat_4_syntax_vs_semantics` | Syntactic Conformance Is Not Semantic Accuracy | Valid JSON can still hold wrong facts | `asset_d4_t2_l1_quote_checks_lab` (`what_if_lab`) |
| **4.2.3 Step 1** *(Lab)* (`topic-4-2-lesson-3`) | `beat_1_audit_extraction_schema` | Auditing the Broken Shipment Manifest Schema | Audit a broken shipping schema | `asset_d4_t2_l3_ex3_schema_inspector` (`config_inspector`) *(shared: 4.3, 4.4)* |
| **4.2.3 Step 2** *(Lab)* (`topic-4-2-lesson-3`) | `beat_2_schema_repair_verification` | Repairing Schema Contracts, Arrays & Provenance Fields | Repair the schema to fit real manifests | `asset_d4_t2_l3_ex3_schema_inspector` (`config_inspector`) *(shared: 4.3, 4.4)* |
| **4.2.3 Step 3** *(Lab)* (`topic-4-2-lesson-3`) | `beat_3_semantic_vs_syntactic_faults` | Stepping Through Schema Errors, Wrong Math & Contradictions | Test schema errors, bad math, and conflicts | `asset_d4_t2_l3_freight_facts_lab` (`what_if_lab`) *(shared: 4.3, 4.4)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t2_l1_json_request` | `request_lab` | Bug reports and quote requests | 4.2.1 Step 1 |
| `asset_d4_t2_l1_schema_check` | `concept_check` | Quick check: 300 Records With a Key Missing | 4.2.1 Step 2 |
| `asset_d4_t2_l1_schema_inspector` | `config_inspector` | Config Inspector: Vendor Contract Extraction Tool Schema | 4.2.1 Step 3 |
| `asset_d4_t2_l1_quote_checks_lab` | `what_if_lab` | Checks before saving five quotes | 4.2.1 Step 4 |
| `asset_d4_t2_l3_ex3_schema_inspector` | `config_inspector` | Shipment Manifest Tool Schema Inspector | 4.2.3 Step 1, 4.2.3 Step 2 |
| `asset_d4_t2_l3_freight_facts_lab` | `what_if_lab` | Freight record: repair, add the letter, or ask a person? | 4.2.3 Step 3 |
| `asset_d4_t2_l3_ex3_validation_sim` | `simulation_lab` | Helios Freight Manifest Checks | Tutor on-demand (`another_way_simulators`): 4.2.1 Step 4, 4.2.3 Step 3 |

- **Lesson Quiz `concept_check` widgets (5):** `asset_d4_t2_l1_quiz_1` (4.2.1 Q1), `asset_d4_t2_l1_quiz_2` (4.2.1 Q2), `asset_d4_t2_l1_quiz_3` (4.2.1 Q3), `asset_d4_t2_l3_quiz_1` (4.2.3 Q1), `asset_d4_t2_l3_quiz_2` (4.2.3 Q2)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (7):**
- **`tt-4-2-end`** (3): `item_tt_d4_t2_end_01_v2`, `item_tt_d4_t2_end_02_v2`, `item_tt_d4_t2_end_03_v2`
- **`tt-4-2-mid`** (4): `item_tt_d4_t2_mid_01_v2`, `item_tt_d4_t2_mid_02_v2`, `item_tt_d4_t2_mid_03_v2`, `item_tt_d4_t2_mid_04_v2`

**Topic Tests — Secondary (8):**
- **`tt-4-1-end`** (1): `item_tt_d4_t1_end_08_v2`
- **`tt-4-2-end`** (3): `item_tt_d4_t2_end_05_v2`, `item_tt_d4_t2_end_07_v2`, `item_tt_d4_t2_end_08_v2`
- **`tt-4-2-mid`** (1): `item_tt_d4_t2_mid_05_v2`
- **`tt-4-3-end`** (2): `item_tt_d4_t3_end_04_v2`, `item_tt_d4_t3_end_06_v2`
- **`tt-5-3-end`** (1): `item_tt_d5_t3_end_01_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s4_06_v2`, `item_mk1_s4_07_v2`
- **`mock-exam-2`** (2): `item_mk2_s4_06_v2`, `item_mk2_s4_07_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_10_v2`, `item_mk3_s4_08_v2`
- **`mock-exam-4`** (2): `item_mk4_s4_05_v2`, `item_mk4_s4_06_v2`

**Mock Exams — Secondary (14):**
- **`mock-exam-1`** (4): `item_mk1_s4_01_v2`, `item_mk1_s4_05_v3`, `item_mk1_s4_08_v2`, `item_mk1_s4_09_v2`
- **`mock-exam-2`** (3): `item_mk2_s2_09_v2`, `item_mk2_s4_01_v3`, `item_mk2_s4_15_v2`
- **`mock-exam-3`** (4): `item_mk3_s1_12_v3`, `item_mk3_s3_11_v2`, `item_mk3_s4_01_v3`, `item_mk3_s4_09_v2`
- **`mock-exam-4`** (3): `item_mk4_s3_08_v3`, `item_mk4_s4_02_v2`, `item_mk4_s4_07_v2`

---

### Task Statement 4.4: Implement validation, retry, and feedback loops for extraction quality

- **Topics:** `topic-4-2` (Structured Output Schemas & Validation-Retry)
- **Exam Guide Scope (`syllabus.yaml`):** Build bounded deterministic validation-and-retry pipelines that distinguish syntactic schema errors from semantic rule violations and supply specific diagnostic feedback without unbounded retries.
- **Coverage Counts:** `2` Lesson(s) · `8` Teaching beat(s) · `6` unique Beat Widget(s) (`3` hands-on lab/inspector, plus `1` Tutor on-demand simulator) · `5` Lesson Quiz check(s) · Topic Tests: `7` primary / `2` secondary · Mock Exams: `8` primary / `4` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.2.2 Step 1** (`topic-4-2-lesson-2`) | `beat_1_two_layer_validation` | Syntactic Schema Checks Plus Semantic Invariants | Run two checks before saving data | `asset_d4_t2_l2_retry_diagram` (`scenario_walkthrough`) |
| **4.2.2 Step 2** (`topic-4-2-lesson-2`) | `beat_2_diagnostic_error_feedback` | Targeted Diagnostic Feedback Over Blind Retries | Tell Claude exactly what failed | `asset_d4_t2_l2_retry_check` (`concept_check`) |
| **4.2.2 Step 3** (`topic-4-2-lesson-2`) | `beat_3_bounded_retry_and_fallback` | Bounded Retry Caps & Safe State Preservation | Cap your retries and protect saved data | `asset_d4_t2_l2_retry_diagram` (`scenario_walkthrough`) |
| **4.2.2 Step 4** (`topic-4-2-lesson-2`) | `beat_4_when_not_to_retry` | Recognizing Non-Retryable Missing & Self-Contradicting Sources | Know when to stop retrying | `asset_d4_t2_l2_nonretry_check` (`concept_check`) |
| **4.2.3 Step 1** *(Lab)* (`topic-4-2-lesson-3`) | `beat_1_audit_extraction_schema` | Auditing the Broken Shipment Manifest Schema | Audit a broken shipping schema | `asset_d4_t2_l3_ex3_schema_inspector` (`config_inspector`) *(shared: 4.3, 4.4)* |
| **4.2.3 Step 2** *(Lab)* (`topic-4-2-lesson-3`) | `beat_2_schema_repair_verification` | Repairing Schema Contracts, Arrays & Provenance Fields | Repair the schema to fit real manifests | `asset_d4_t2_l3_ex3_schema_inspector` (`config_inspector`) *(shared: 4.3, 4.4)* |
| **4.2.3 Step 3** *(Lab)* (`topic-4-2-lesson-3`) | `beat_3_semantic_vs_syntactic_faults` | Stepping Through Schema Errors, Wrong Math & Contradictions | Test schema errors, bad math, and conflicts | `asset_d4_t2_l3_freight_facts_lab` (`what_if_lab`) *(shared: 4.3, 4.4)* |
| **4.2.3 Step 4** *(Lab)* (`topic-4-2-lesson-3`) | `beat_4_bounded_repair_and_fallback` | Bounded Self-Repair & Safe Fallback Verification | Spot the bug in a retry handler | `asset_d4_t2_l3_repair_request` (`request_lab`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t2_l2_retry_diagram` | `scenario_walkthrough` | Larkfield Schools' Trip Lists | 4.2.2 Step 1, 4.2.2 Step 3 |
| `asset_d4_t2_l2_retry_check` | `concept_check` | Quick check: One Paraphrased Quote | 4.2.2 Step 2 |
| `asset_d4_t2_l2_nonretry_check` | `concept_check` | Quick check: Two Failed Fields in a Lab Agreement | 4.2.2 Step 4 |
| `asset_d4_t2_l3_ex3_schema_inspector` | `config_inspector` | Shipment Manifest Tool Schema Inspector | 4.2.3 Step 1, 4.2.3 Step 2 |
| `asset_d4_t2_l3_freight_facts_lab` | `what_if_lab` | Freight record: repair, add the letter, or ask a person? | 4.2.3 Step 3 |
| `asset_d4_t2_l3_repair_request` | `request_lab` | Museum wall text repair call | 4.2.3 Step 4 |
| `asset_d4_t2_l3_ex3_validation_sim` | `simulation_lab` | Helios Freight Manifest Checks | Tutor on-demand (`another_way_simulators`): 4.2.2 Step 1, 4.2.2 Step 4, 4.2.3 Step 3 |

- **Lesson Quiz `concept_check` widgets (5):** `asset_d4_t2_l2_quiz_1` (4.2.2 Q1), `asset_d4_t2_l2_quiz_2` (4.2.2 Q2), `asset_d4_t2_l2_quiz_3` (4.2.2 Q3), `asset_d4_t2_l3_quiz_2` (4.2.3 Q2), `asset_d4_t2_l3_quiz_3` (4.2.3 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (7):**
- **`tt-4-2-end`** (5): `item_tt_d4_t2_end_04_v2`, `item_tt_d4_t2_end_05_v2`, `item_tt_d4_t2_end_06_v2`, `item_tt_d4_t2_end_07_v2`, `item_tt_d4_t2_end_08_v2`
- **`tt-4-2-mid`** (2): `item_tt_d4_t2_mid_05_v2`, `item_tt_d4_t2_mid_06_v2`

**Topic Tests — Secondary (2):**
- **`tt-4-2-end`** (1): `item_tt_d4_t2_end_03_v2`
- **`tt-4-4-end`** (1): `item_tt_d4_t4_end_03_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s4_08_v2`, `item_mk1_s4_09_v2`
- **`mock-exam-2`** (2): `item_mk2_s4_08_v2`, `item_mk2_s4_09_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_11_v2`, `item_mk3_s4_09_v2`
- **`mock-exam-4`** (2): `item_mk4_s4_07_v2`, `item_mk4_s4_08_v2`

**Mock Exams — Secondary (4):**
- **`mock-exam-1`** (1): `item_mk1_s4_11_v2`
- **`mock-exam-2`** (2): `item_mk2_s4_07_v2`, `item_mk2_s4_11_v2`
- **`mock-exam-4`** (1): `item_mk4_s4_14_v2`

---

### Task Statement 4.5: Design efficient batch processing strategies

- **Topics:** `topic-4-3` (Message Batches API & SLA Tradeoffs)
- **Exam Guide Scope (`syllabus.yaml`):** Identify latency-tolerant workloads suited for asynchronous 24-hour Message Batches processing (50% cost savings, no multi-turn tool calling) versus blocking flows, size submission frequency to SLA budgets, correlate results via custom_id, and resubmit only failed rows selectively.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `4` unique Beat Widget(s) (`3` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `6` primary / `0` secondary · Mock Exams: `8` primary / `0` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.3.1 Step 1** (`topic-4-3-lesson-1`) | `beat_1_sla_workload_matching` | 24-Hour Processing Window, Synchronous Boundaries & Two-Batch Code Lookups | Match the API to your deadline | `asset_d4_t3_l1_garden_club_lab` (`what_if_lab`) |
| **4.3.1 Step 2** (`topic-4-3-lesson-1`) | `beat_2_custom_id_correlation` | Exact Record Correlation via custom_id | Tag every row with a custom_id | `asset_d4_t3_l1_batches_diagram` (`scenario_walkthrough`) |
| **4.3.1 Step 3** (`topic-4-3-lesson-1`) | `beat_3_partial_failure_resubmission` | Partitioning Results & Resubmitting Only Failed Rows | Keep what worked, retry only failures | `asset_d4_t3_l1_photo_captions_lab` (`what_if_lab`) |
| **4.3.1 Step 4** (`topic-4-3-lesson-1`) | `beat_4_pilot_before_scale` | Sizing Pilot Trials & Batch Submission Cadence for a Deadline | Size your trial and schedule to the deadline | `asset_d4_t3_l1_job_board_lab` (`what_if_lab`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t3_l1_garden_club_lab` | `what_if_lab` | Garden club plant letters | 4.3.1 Step 1 |
| `asset_d4_t3_l1_batches_diagram` | `scenario_walkthrough` | Cedarbrook Labs Batch Pipeline | 4.3.1 Step 2 |
| `asset_d4_t3_l1_photo_captions_lab` | `what_if_lab` | 600 photo captions across two batches | 4.3.1 Step 3 |
| `asset_d4_t3_l1_job_board_lab` | `what_if_lab` | Job board 30-hour deadline | 4.3.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d4_t3_l1_quiz_1` (4.3.1 Q1), `asset_d4_t3_l1_quiz_2` (4.3.1 Q2), `asset_d4_t3_l1_quiz_3` (4.3.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (6):**
- **`tt-4-3-end`** (6): `item_tt_d4_t3_end_01_v2`, `item_tt_d4_t3_end_02_v2`, `item_tt_d4_t3_end_03_v2`, `item_tt_d4_t3_end_04_v2`, `item_tt_d4_t3_end_05_v2`, `item_tt_d4_t3_end_06_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s4_10_v2`, `item_mk1_s4_11_v2`
- **`mock-exam-2`** (2): `item_mk2_s4_10_v2`, `item_mk2_s4_11_v2`
- **`mock-exam-3`** (2): `item_mk3_s4_10_v2`, `item_mk3_s4_11_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_12_v2`, `item_mk4_s4_09_v2`

**Mock Exams — Secondary (0):**
_None_

---

### Task Statement 4.6: Design multi-instance and multi-pass review architectures

- **Topics:** `topic-4-4` (Multi-Instance & Multi-Pass Review)
- **Exam Guide Scope (`syllabus.yaml`):** Separate generation from verification using fresh-context independent reviewer instances (overcoming retained-context bias that self-review prompts and same-session extended thinking cannot eliminate), layer per-file and cross-file integration passes, and run verification passes with confidence reporting for calibrated review routing.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `6` primary / `1` secondary · Mock Exams: `8` primary / `3` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **4.4.1 Step 1** (`topic-4-4-lesson-1`) | `beat_1_self_review_bias` | Why Same-Session Self-Review Questions Its Own Decisions Less | Why self-review misses your own bugs | `asset_d4_t4_l1_multipass_walkthrough` (`scenario_walkthrough`) |
| **4.4.1 Step 2** (`topic-4-4-lesson-1`) | `beat_2_fresh_context_reviewer` | Independent Fresh-Context Reviewer Instances | Start the reviewer with a clean slate | `asset_d4_t4_l1_shop_move_request` (`request_lab`) |
| **4.4.1 Step 3** (`topic-4-4-lesson-1`) | `beat_3_per_file_vs_cross_file_passes` | Layering Per-File Passes with Cross-File Integration Passes | Split big reviews into focused passes | `asset_d4_t4_l1_multipass_check` (`concept_check`) |
| **4.4.1 Step 4** (`topic-4-4-lesson-1`) | `beat_4_finding_verification_synthesis` | Evidence Verification, Rule Tracking & Synthesis Pass | Turn raw findings into a useful report | `asset_d4_t4_l1_multipass_walkthrough` (`scenario_walkthrough`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d4_t4_l1_multipass_walkthrough` | `scenario_walkthrough` | Beacon Commerce's Unreliable Reviews | 4.4.1 Step 1, 4.4.1 Step 4 |
| `asset_d4_t4_l1_shop_move_request` | `request_lab` | Shop site move plan review | 4.4.1 Step 2 |
| `asset_d4_t4_l1_multipass_check` | `concept_check` | Quick check: One Small Change, One Big One | 4.4.1 Step 3 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d4_t4_l1_quiz_1` (4.4.1 Q1), `asset_d4_t4_l1_quiz_2` (4.4.1 Q2), `asset_d4_t4_l1_quiz_3` (4.4.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (6):**
- **`tt-4-4-end`** (6): `item_tt_d4_t4_end_01_v2`, `item_tt_d4_t4_end_02_v2`, `item_tt_d4_t4_end_03_v2`, `item_tt_d4_t4_end_04_v2`, `item_tt_d4_t4_end_05_v2`, `item_tt_d4_t4_end_06_v2`

**Topic Tests — Secondary (1):**
- **`tt-4-1-end`** (1): `item_tt_d4_t1_end_04_v2`

**Mock Exams — Primary (8):**
- **`mock-exam-1`** (2): `item_mk1_s3_14_v2`, `item_mk1_s3_15_v2`
- **`mock-exam-2`** (2): `item_mk2_s2_11_v2`, `item_mk2_s2_12_v2`
- **`mock-exam-3`** (2): `item_mk3_s4_12_v2`, `item_mk3_s4_13_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_13_v2`, `item_mk4_s4_10_v2`

**Mock Exams — Secondary (3):**
- **`mock-exam-3`** (1): `item_mk3_s4_02_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_09_v2`, `item_mk4_s4_15_v3`

---

## Domain 5: Context Management & Reliability (15%)

### Task Statement 5.1: Manage conversation context to preserve critical information across long interactions *(v1.2 addition)*

- **Topics:** `topic-5-1` (Context Budgets, Sliding Windows & Exploration)
- **Exam Guide Scope (`syllabus.yaml`):** Preserve critical information across long conversations by pinning transactional facts (IDs, amounts, dates, statuses) in a persistent case-facts block outside summarized history, trimming verbose tool outputs, managing sliding windows and tool-definition overhead, and ordering aggregated inputs against lost-in-the-middle effects.
- **Coverage Counts:** `2` Lesson(s) · `7` Teaching beat(s) · `7` unique Beat Widget(s) (`7` hands-on lab/inspector) · `5` Lesson Quiz check(s) · Topic Tests: `5` primary / `4` secondary · Mock Exams: `11` primary / `21` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.1.1 Step 1** (`topic-5-1-lesson-1`) | `beat_1_tool_definition_overhead` | Context Window Accounting & Tool-Definition Overhead | Every tool definition uses up working space | `asset_d5_t1_l1_tools_request` (`request_lab`) |
| **5.1.1 Step 2** (`topic-5-1-lesson-1`) | `beat_2_progressive_disclosure` | Progressive Disclosure & On-Demand Reference Loading | Choosing what loads at startup | `asset_d5_t1_l1_guides_request` (`request_lab`) |
| **5.1.1 Step 3** (`topic-5-1-lesson-1`) | `beat_3_trimming_raw_tool_outputs` | Trimming Verbose Tool Outputs & Lost-in-the-Middle Recall | What noisy tool results do to recall | `asset_d5_t1_l1_pitches_request` (`request_lab`) |
| **5.1.1 Step 4** (`topic-5-1-lesson-1`) | `beat_4_conceptual_prefix_stability` | Conceptual Prefix-Caching Awareness & Static-First Layout | What lets Claude reuse earlier work | `asset_d5_t1_l1_cache_request` (`request_lab`) |
| **5.1.2 Step 1** *(Lab)* (`topic-5-1-lesson-2`) | `beat_1_compaction_triggers` | Sliding Windows & Proactive Compaction Triggers | Shrink the chat before quality drops | `asset_d5_t1_l2_window_request` (`request_lab`) |
| **5.1.2 Step 2** *(Lab)* (`topic-5-1-lesson-2`) | `beat_2_fact_preserving_summaries` | Preserving Exact Facts, Amounts & Decisions Across Compaction | What a summary needs to hold | `asset_d5_t1_l2_summary_request` (`request_lab`) |
| **5.1.2 Step 3** *(Lab)* (`topic-5-1-lesson-2`) | `beat_3_prompt_only_and_prefix_safety` | Prompt-Only Compaction & Immutable Audit History | What compaction should leave alone | `asset_d5_t1_l2_compaction_sim` (`simulation_lab`) *(shared: 5.4, 5.1)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t1_l1_tools_request` | `request_lab` | Campsite arrival check-in tools | 5.1.1 Step 1 |
| `asset_d5_t1_l1_guides_request` | `request_lab` | Campsite rules and guides | 5.1.1 Step 2 |
| `asset_d5_t1_l1_pitches_request` | `request_lab` | Campsite pitch lookup results | 5.1.1 Step 3 |
| `asset_d5_t1_l1_cache_request` | `request_lab` | Campsite guest requests | 5.1.1 Step 4 |
| `asset_d5_t1_l2_window_request` | `request_lab` | Moving a shop and a blog | 5.1.2 Step 1 |
| `asset_d5_t1_l2_summary_request` | `request_lab` | Keeping facts across repeated shrinks | 5.1.2 Step 2 |
| `asset_d5_t1_l2_compaction_sim` | `simulation_lab` | Lab: Four Ways to Compact a Refund Chat | 5.1.2 Step 3; also Tutor on-demand on 5.1.2 Step 2 |

- **Lesson Quiz `concept_check` widgets (5):** `asset_d5_t1_l1_quiz_1` (5.1.1 Q1), `asset_d5_t1_l1_quiz_2` (5.1.1 Q2), `asset_d5_t1_l1_quiz_3` (5.1.1 Q3), `asset_d5_t1_l2_quiz_1` (5.1.2 Q1), `asset_d5_t1_l2_quiz_2` (5.1.2 Q2)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (5):**
- **`tt-5-1-end`** (5): `item_tt_d5_t1_end_01_v2`, `item_tt_d5_t1_end_02_v2`, `item_tt_d5_t1_end_03_v2`, `item_tt_d5_t1_end_04_v2`, `item_tt_d5_t1_end_05_v3`

**Topic Tests — Secondary (4):**
- **`tt-2-3-end`** (1): `item_tt_d2_t3_end_04_v2`
- **`tt-2-4-end`** (1): `item_tt_d2_t4_end_02_v2`
- **`tt-4-4-end`** (1): `item_tt_d4_t4_end_06_v2`
- **`tt-5-3-end`** (1): `item_tt_d5_t3_end_08_v2`

**Mock Exams — Primary (11):**
- **`mock-exam-1`** (3): `item_mk1_s2_14_v2`, `item_mk1_s4_12_v2`, `item_mk1_s4_13_v3`
- **`mock-exam-2`** (3): `item_mk2_s2_13_v3`, `item_mk2_s4_12_v3`, `item_mk2_s4_13_v2`
- **`mock-exam-3`** (2): `item_mk3_s1_13_v2`, `item_mk3_s3_12_v2`
- **`mock-exam-4`** (3): `item_mk4_s3_14_v2`, `item_mk4_s4_11_v2`, `item_mk4_s4_13_v2`

**Mock Exams — Secondary (21):**
- **`mock-exam-1`** (2): `item_mk1_s3_03_v2`, `item_mk1_s3_15_v2`
- **`mock-exam-2`** (7): `item_mk2_s2_01_v2`, `item_mk2_s2_03_v2`, `item_mk2_s2_04_v2`, `item_mk2_s2_08_v2`, `item_mk2_s2_15_v2`, `item_mk2_s3_12_v2`, `item_mk2_s4_05_v2`
- **`mock-exam-3`** (8): `item_mk3_s1_04_v2`, `item_mk3_s2_10_v3`, `item_mk3_s2_13_v3`, `item_mk3_s2_15_v2`, `item_mk3_s3_02_v3`, `item_mk3_s3_05_v2`, `item_mk3_s3_14_v3`, `item_mk3_s4_13_v2`
- **`mock-exam-4`** (4): `item_mk4_s1_15_v3`, `item_mk4_s2_11_v3`, `item_mk4_s3_05_v2`, `item_mk4_s4_09_v2`

---

### Task Statement 5.2: Design effective escalation and ambiguity resolution patterns

- **Topics:** `topic-5-2` (Escalation, Ambiguity & Error Propagation)
- **Exam Guide Scope (`syllabus.yaml`):** Define explicit deterministic escalation triggers for policy exceptions, high-risk actions, or irreconcilable user ambiguity, and route approval gates through canUseTool or structured handoffs rather than guessing.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `2` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `1` secondary · Mock Exams: `6` primary / `7` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.2.1 Step 1** (`topic-5-2-lesson-1`) | `beat_1_deterministic_escalation_triggers` | Explicit Policy Triggers vs. Sentiment-Based Escalation | When written rules require a person | `asset_d5_t2_l1_handover_lab` (`what_if_lab`) |
| **5.2.1 Step 2** (`topic-5-2-lesson-1`) | `beat_2_resolving_ambiguity` | Clarifying Ambiguous User Intent Without Guessing | When a request could mean several things | `asset_d5_t2_l1_escalation_walkthrough` (`scenario_walkthrough`) |
| **5.2.1 Step 3** (`topic-5-2-lesson-1`) | `beat_3_can_use_tool_gates` | Interactive Approval Gates via Agent SDK canUseTool | When a tool call needs a person's yes | `asset_d5_t2_l1_escalation_walkthrough` (`scenario_walkthrough`) |
| **5.2.1 Step 4** (`topic-5-2-lesson-1`) | `beat_4_structured_escalation_packets` | Structured Handoff Packets for Unresolvable Exceptions | Package what a human reviewer needs to decide | `asset_d5_t2_l1_escalation_walkthrough` (`scenario_walkthrough`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t2_l1_handover_lab` | `what_if_lab` | Maya's web shop | 5.2.1 Step 1 |
| `asset_d5_t2_l1_escalation_walkthrough` | `scenario_walkthrough` | Walkthrough: An Operation on Friday | 5.2.1 Step 2, 5.2.1 Step 3, 5.2.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d5_t2_l1_quiz_1` (5.2.1 Q1), `asset_d5_t2_l1_quiz_2` (5.2.1 Q2), `asset_d5_t2_l1_quiz_3` (5.2.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-5-2-end`** (4): `item_tt_d5_t2_end_01_v2`, `item_tt_d5_t2_end_02_v2`, `item_tt_d5_t2_end_03_v2`, `item_tt_d5_t2_end_04_v2`

**Topic Tests — Secondary (1):**
- **`tt-5-3-end`** (1): `item_tt_d5_t3_end_04_v2`

**Mock Exams — Primary (6):**
- **`mock-exam-1`** (1): `item_mk1_s1_14_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_14_v2`, `item_mk2_s2_14_v3`
- **`mock-exam-3`** (2): `item_mk3_s3_13_v2`, `item_mk3_s4_15_v2`
- **`mock-exam-4`** (1): `item_mk4_s1_14_v2`

**Mock Exams — Secondary (7):**
- **`mock-exam-1`** (2): `item_mk1_s1_04_v2`, `item_mk1_s4_15_v2`
- **`mock-exam-2`** (2): `item_mk2_s1_05_v3`, `item_mk2_s4_09_v2`
- **`mock-exam-3`** (1): `item_mk3_s2_03_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_06_v3`, `item_mk4_s4_08_v2`

#### Coverage Notes & Flags

- Low unique widget variety (non-blocking): 2 unique Step widgets across 4 Steps (1 `what_if_lab` on Step 1; 1 `scenario_walkthrough` reused across Steps 2–4).

---

### Task Statement 5.3: Implement error propagation strategies across multi-agent systems

- **Topics:** `topic-5-2` (Escalation, Ambiguity & Error Propagation)
- **Exam Guide Scope (`syllabus.yaml`):** Propagate structured subagent failures back to coordinators while preserving partial successes, distinguishing hard failures from empty coverage, and reporting incomplete coverage transparently in final outputs.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `1` secondary · Mock Exams: `5` primary / `5` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.2.2 Step 1** (`topic-5-2-lesson-2`) | `beat_1_typed_failure_envelopes` | Structured Subagent Error Envelopes vs. Silent Masking | What a failing subagent should send back | `asset_d5_t2_l2_error_propagation_arch` (`scenario_walkthrough`) |
| **5.2.2 Step 2** (`topic-5-2-lesson-2`) | `beat_2_empty_vs_error` | Distinguishing Legitimate Empty Results from Execution Errors | Empty results and broken checks are not the same | `asset_d5_t2_l2_error_propagation_arch` (`scenario_walkthrough`) |
| **5.2.2 Step 3** (`topic-5-2-lesson-2`) | `beat_3_preserving_partial_successes` | Isolating Worker Faults & Preserving Partial Successes | When one worker fails and the others finish | `asset_d5_t2_l2_crash_recovery_lab` (`what_if_lab`) *(shared: 5.3, 5.4)* |
| **5.2.2 Step 4** (`topic-5-2-lesson-2`) | `beat_4_transparent_coverage_gaps` | Honest Coverage-Gap Reporting in Coordinator Synthesis | Before the coordinator signs off | `asset_d5_t2_l2_error_prop_concept_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t2_l2_error_propagation_arch` | `scenario_walkthrough` | Walkthrough: An Incident Review With Three Subagents | 5.2.2 Step 1, 5.2.2 Step 2 |
| `asset_d5_t2_l2_crash_recovery_lab` | `what_if_lab` | Mail-sending search: timeout, then restart | 5.2.2 Step 3 |
| `asset_d5_t2_l2_error_prop_concept_check` | `concept_check` | Quick check: Opening a Swimming Lake | 5.2.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d5_t2_l2_quiz_1` (5.2.2 Q1), `asset_d5_t2_l2_quiz_2` (5.2.2 Q2), `asset_d5_t2_l2_quiz_3` (5.2.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-5-2-end`** (4): `item_tt_d5_t2_end_05_v2`, `item_tt_d5_t2_end_06_v2`, `item_tt_d5_t2_end_07_v2`, `item_tt_d5_t2_end_08_v2`

**Topic Tests — Secondary (1):**
- **`tt-2-2-end`** (1): `item_tt_d2_t2_end_06_v2`

**Mock Exams — Primary (5):**
- **`mock-exam-1`** (1): `item_mk1_s2_13_v3`
- **`mock-exam-2`** (1): `item_mk2_s1_15_v2`
- **`mock-exam-3`** (1): `item_mk3_s1_14_v2`
- **`mock-exam-4`** (2): `item_mk4_s3_15_v2`, `item_mk4_s4_12_v3`

**Mock Exams — Secondary (5):**
- **`mock-exam-1`** (2): `item_mk1_s2_08_v2`, `item_mk1_s2_10_v2`
- **`mock-exam-2`** (1): `item_mk2_s3_10_v2`
- **`mock-exam-4`** (2): `item_mk4_s1_11_v2`, `item_mk4_s4_01_v2`

---

### Task Statement 5.4: Manage context effectively in large codebase exploration

- **Topics:** `topic-5-1` (Context Budgets, Sliding Windows & Exploration)
- **Exam Guide Scope (`syllabus.yaml`):** Manage context across large codebase explorations using scratchpad files for verified findings, subagent delegation to isolate verbose discovery, structured state-export manifests for crash recovery, and /compact when exploration context fills.
- **Coverage Counts:** `2` Lesson(s) · `3` Teaching beat(s) · `3` unique Beat Widget(s) (`3` hands-on lab/inspector) · `1` Lesson Quiz check(s) · Topic Tests: `3` primary / `1` secondary · Mock Exams: `5` primary / `2` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.1.2 Step 3** *(Lab)* (`topic-5-1-lesson-2`) | `beat_3_prompt_only_and_prefix_safety` | Prompt-Only Compaction & Immutable Audit History | What compaction should leave alone | `asset_d5_t1_l2_compaction_sim` (`simulation_lab`) *(shared: 5.4, 5.1)* |
| **5.1.2 Step 4** *(Lab)* (`topic-5-1-lesson-2`) | `beat_4_exploration_scratchpads` | Managing Context in Large Codebase Exploration | Keep a large codebase investigation clean | `asset_d5_t1_l2_notes_request` (`request_lab`) |
| **5.2.2 Step 3** (`topic-5-2-lesson-2`) | `beat_3_preserving_partial_successes` | Isolating Worker Faults & Preserving Partial Successes | When one worker fails and the others finish | `asset_d5_t2_l2_crash_recovery_lab` (`what_if_lab`) *(shared: 5.3, 5.4)* |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t1_l2_compaction_sim` | `simulation_lab` | Lab: Four Ways to Compact a Refund Chat | 5.1.2 Step 3; also Tutor on-demand on 5.1.2 Step 2 |
| `asset_d5_t1_l2_notes_request` | `request_lab` | Carrying findings across /compact and /clear | 5.1.2 Step 4 |
| `asset_d5_t2_l2_crash_recovery_lab` | `what_if_lab` | Mail-sending search: timeout, then restart | 5.2.2 Step 3 |

- **Lesson Quiz `concept_check` widgets (1):** `asset_d5_t1_l2_quiz_3` (5.1.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (3):**
- **`tt-5-1-end`** (3): `item_tt_d5_t1_end_06_v2`, `item_tt_d5_t1_end_07_v2`, `item_tt_d5_t1_end_08_v2`

**Topic Tests — Secondary (1):**
- **`tt-2-4-end`** (1): `item_tt_d2_t4_end_06_v2`

**Mock Exams — Primary (5):**
- **`mock-exam-1`** (1): `item_mk1_s1_15_v2`
- **`mock-exam-2`** (1): `item_mk2_s2_15_v2`
- **`mock-exam-3`** (2): `item_mk3_s3_14_v3`, `item_mk3_s3_15_v2`
- **`mock-exam-4`** (1): `item_mk4_s1_15_v3`

**Mock Exams — Secondary (2):**
- **`mock-exam-1`** (1): `item_mk1_s4_02_v2`
- **`mock-exam-4`** (1): `item_mk4_s2_07_v2`

#### Coverage Notes & Flags

- Leanest objective by Step/Quiz count (non-blocking): 3 Steps with `5.4`-tagged widget assets (`5.1.2` Steps 3–4 plus `5.2.2` Step 3's cross-tagged crash-recovery lab) and 1 Lesson Quiz check (`asset_d5_t1_l2_quiz_3`). `5.1.2` Step 4 also cross-references `1.4.2` Step 4 (`beat_4_crash_and_stale_state_recovery`, tagged `1.7`) for crash-recovery state-export manifests.
- Cross-Task-Statement link hygiene: `item_mk2_s2_15_v2` and `item_mk3_s3_14_v3` (both primary `5.4`, secondary `5.1`) list `5.1.2 Step 2` (`beat_2_fact_preserving_summaries`, whose widget asset is tagged `5.1` only while Lesson `5.1.2` covers `5.4` & `5.1`) alongside `5.1.2 Step 4` (`5.4`).

---

### Task Statement 5.5: Design human review workflows and confidence calibration

- **Topics:** `topic-5-3` (Confidence Calibration & Information Provenance)
- **Exam Guide Scope (`syllabus.yaml`):** Avoid raw uncalibrated self-reported confidence gates; output field-level confidence scores calibrated against labeled validation sets, validate accuracy by document type and field segment, route low calibrated confidence or ambiguous/contradictory extractions to human review, and run stratified random sampling of high-confidence extractions.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `4` primary / `1` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.3.1 Step 1** (`topic-5-3-lesson-1`) | `beat_1_uncalibrated_confidence_trap` | Calibrating Field-Level Confidence vs. Raw Self-Reported Gates | Test confidence scores against real answers | `asset_d5_t3_l1_review_limits_lab` (`what_if_lab`) |
| **5.3.1 Step 2** (`topic-5-3-lesson-1`) | `beat_2_per_field_and_category_metrics` | Per-Field & Per-Category Accuracy Tracking | What one overall average can hide | `asset_d5_t3_l1_calibration_walkthrough` (`scenario_walkthrough`) |
| **5.3.1 Step 3** (`topic-5-3-lesson-1`) | `beat_3_stratified_human_sampling` | Stratified Human-Review Sampling Across Risk Tiers | Choosing which documents people check | `asset_d5_t3_l1_calibration_walkthrough` (`scenario_walkthrough`) |
| **5.3.1 Step 4** (`topic-5-3-lesson-1`) | `beat_4_targeted_audit_queues` | Targeted Audit Queues & Ongoing Recalibration | Keep review working as documents change | `asset_d5_t3_l1_calibration_concept_check` (`concept_check`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t3_l1_review_limits_lab` | `what_if_lab` | Start times from emails, PDFs and photos | 5.3.1 Step 1 |
| `asset_d5_t3_l1_calibration_walkthrough` | `scenario_walkthrough` | Walkthrough: Review Quality on a Subcontract Extraction Pipeline | 5.3.1 Step 2, 5.3.1 Step 3 |
| `asset_d5_t3_l1_calibration_concept_check` | `concept_check` | Quick check: An Insurance Intake Pipeline | 5.3.1 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d5_t3_l1_quiz_1` (5.3.1 Q1), `asset_d5_t3_l1_quiz_2` (5.3.1 Q2), `asset_d5_t3_l1_quiz_3` (5.3.1 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-5-3-end`** (4): `item_tt_d5_t3_end_01_v2`, `item_tt_d5_t3_end_02_v2`, `item_tt_d5_t3_end_03_v2`, `item_tt_d5_t3_end_04_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (4):**
- **`mock-exam-1`** (1): `item_mk1_s4_14_v2`
- **`mock-exam-2`** (1): `item_mk2_s4_14_v3`
- **`mock-exam-3`** (1): `item_mk3_s4_14_v3`
- **`mock-exam-4`** (1): `item_mk4_s4_14_v2`

**Mock Exams — Secondary (1):**
- **`mock-exam-4`** (1): `item_mk4_s4_05_v2`

---

### Task Statement 5.6: Preserve information provenance and handle uncertainty in multi-source synthesis

- **Topics:** `topic-5-3` (Confidence Calibration & Information Provenance)
- **Exam Guide Scope (`syllabus.yaml`):** Maintain claim-level source attribution and temporal metadata across synthesis steps, and surface conflicting authoritative sources explicitly rather than silently averaging or flattening contradictions.
- **Coverage Counts:** `1` Lesson(s) · `4` Teaching beat(s) · `3` unique Beat Widget(s) (`1` hands-on lab/inspector) · `3` Lesson Quiz check(s) · Topic Tests: `4` primary / `0` secondary · Mock Exams: `5` primary / `6` secondary

#### Teaching Beats

| Lesson & Beat | `beat_id` | Beat Title | Learner Step Title | Beat Widget (`widget_kind`) |
| --- | --- | --- | --- | --- |
| **5.3.2 Step 1** (`topic-5-3-lesson-2`) | `beat_1_claim_level_attribution` | Claim-Level Source Attribution vs. Unlinked Bibliographies | Where did this claim come from? | `asset_d5_t3_l2_provenance_walkthrough` (`scenario_walkthrough`) |
| **5.3.2 Step 2** (`topic-5-3-lesson-2`) | `beat_2_temporal_metadata` | Tracking Publication Dates, Effective Periods & Supersession | When sources carry different dates | `asset_d5_t3_l2_provenance_walkthrough` (`scenario_walkthrough`) |
| **5.3.2 Step 3** (`topic-5-3-lesson-2`) | `beat_3_surfacing_conflicts` | Reconciling Conflicting Authoritative Sources Without Flattening | When two reliable sources disagree | `asset_d5_t3_l2_provenance_concept_check` (`concept_check`) |
| **5.3.2 Step 4** (`topic-5-3-lesson-2`) | `beat_4_provenance_across_subagents` | Carrying Provenance Through Multi-Agent Synthesis & Compaction | Carry source links through every handoff | `asset_d5_t3_l2_claim_handoff_lab` (`what_if_lab`) |

#### Interactive Practice Widgets

| `asset_id` | `widget_kind` | Title | Placement |
| --- | --- | --- | --- |
| `asset_d5_t3_l2_provenance_walkthrough` | `scenario_walkthrough` | Walkthrough: A Refrigerant Safety Brief | 5.3.2 Step 1, 5.3.2 Step 2 |
| `asset_d5_t3_l2_provenance_concept_check` | `concept_check` | Quick check: Who Recycles Glass? | 5.3.2 Step 3 |
| `asset_d5_t3_l2_claim_handoff_lab` | `what_if_lab` | Online shop claims across two subagents | 5.3.2 Step 4 |

- **Lesson Quiz `concept_check` widgets (3):** `asset_d5_t3_l2_quiz_1` (5.3.2 Q1), `asset_d5_t3_l2_quiz_2` (5.3.2 Q2), `asset_d5_t3_l2_quiz_3` (5.3.2 Q3)

#### Graded Assessment Items (IDs Only)

**Topic Tests — Primary (4):**
- **`tt-5-3-end`** (4): `item_tt_d5_t3_end_05_v2`, `item_tt_d5_t3_end_06_v2`, `item_tt_d5_t3_end_07_v2`, `item_tt_d5_t3_end_08_v2`

**Topic Tests — Secondary (0):**
_None_

**Mock Exams — Primary (5):**
- **`mock-exam-1`** (2): `item_mk1_s2_15_v2`, `item_mk1_s4_15_v2`
- **`mock-exam-2`** (1): `item_mk2_s4_15_v2`
- **`mock-exam-3`** (1): `item_mk3_s1_15_v2`
- **`mock-exam-4`** (1): `item_mk4_s4_15_v3`

**Mock Exams — Secondary (6):**
- **`mock-exam-1`** (1): `item_mk1_s2_14_v2`
- **`mock-exam-2`** (3): `item_mk2_s3_03_v2`, `item_mk2_s4_03_v2`, `item_mk2_s4_13_v2`
- **`mock-exam-4`** (2): `item_mk4_s4_03_v2`, `item_mk4_s4_10_v2`

---
