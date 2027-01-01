# Author Guide: Request Lab and What-if Lab Interactive Widgets

This guide covers authoring **Request Lab** (`request_lab`) and **What-if Lab** (`what_if_lab`) **Interactive Widgets** for **Lessons** across Introclaude's **Courses** (one **Course** per **Exam**). It is self-contained: following the schemas, rules, and validation steps below produces valid YAML assets that pass `pnpm content:cli validate` with no code changes.

> **Core architectural boundary (ADR-0001):** Both lab kinds are typed, server-compiled widgets whose entire result table is written by hand in YAML. No model is called while a learner waits, no API key is needed, and the result table stays on the server (`serverSecrets.lab`). **Request Lab** and **What-if Lab** are used in **Lessons** only—never in **Topic Tests** or **Mock Exams**—and the **Tutor** never opens or generates either kind.

---

## 1. Choosing the Right Interactive Widget

Pick a widget by what the **Teaching beat** (learner label: *Step*) needs the learner to *do*, not just read.

### Request Lab (`widget_kind: request_lab`)

Use **Request Lab** when the learner should act as the program calling Claude—sending a request, inspecting Claude's example reply or the API's error, and seeing how changing the request changes what happens next.

| Form (`lab.form`) | What the learner does | Best used when teaching… | Reference Step |
|---|---|---|---|
| `turns` | Sends the growing message list turn by turn and picks what the tool returns on each branch. | How an agentic loop works: Claude asks, your program runs the tool, every request resends the full history, and Claude chooses the next step from the result. | 1.1.1 Step 1 (`asset_d1_t1_l1_visit_request`) |
| `build` | Ticks content blocks and reorders them with **Up**/**Down** to assemble the next `user` message, then sends it (1–3 rounds). | Exact message-assembly rules: matching `tool_use_id`, putting `tool_result` blocks before new text, parallel tool calls, and API 400 rejection rules. | 1.1.1 Step 3 (`asset_d1_t1_l1_next_message`) |
| `size` | Toggles options or tick boxes, watches the context-window size bar and request parts update live, then sends to see Claude's reply. | Context-window tradeoffs: tool-definition overhead, progressive disclosure (on-demand loading), trimming raw tool results, and placement in long inputs. | 5.1.1 Steps 1–3 (`tools_request`, `guides_request`, `pitches_request`) |
| `order` | Reorders movable request parts with **Up**/**Down** and sends two consecutive requests to see which parts are tagged **Read from cache** vs **Read again**. | Prefix stability and conceptual prompt caching: static parts first, changing parts last, and how any early change invalidates everything after it. | 5.1.1 Step 4 (`asset_d5_t1_l1_cache_request`) |

### What-if Lab (`widget_kind: what_if_lab`)

Use **What-if Lab** when the learner should predict an outcome, vary one setting or case fact, and immediately see the consequence below the controls.

| Form (`lab.form`) | What the learner does | Best used when teaching… | Reference Step |
|---|---|---|---|
| `guess_and_run` | Sets 1–4 controls (options, tick boxes, or a number field), picks a guess on the first run, clicks **Run**, and inspects the result summary and per-row outcomes until all rows go right. | Decision rules, thresholds, and failure-handling combinations: `stop_reason` branching, round limits, error flags, error categories/retry flags, and partial-failure recovery. | 1.1.1 Steps 2 & 4 (`stop_rule_lab`, `round_limit_lab`); 2.2.1 Steps 1, 2 & 4 |
| `change_a_fact` | First clicks the single sentence in a short case that decides the current best answer; then switches one fact per round to move the **Best answer now** tag across answers (including one trick round where a change does nothing), then freely explores. | Exam-style case analysis where changing one fact flips the right answer (and irrelevant details do not)—for example, timeout vs valid empty result vs truncated list. | 2.2.1 Step 3 (`asset_d2_t2_l1_owl_search_lab`) |

### When to use the five older Interactive Widget kinds instead

Keep using the five original kinds when the concept does not need a request/reply loop or a multi-combination outcome table:

| `widget_kind` | Use when… |
|---|---|
| `config_inspector` | The learner edits or inspects real configuration files (e.g., `CLAUDE.md`, `.claude/settings.json`, hooks, MCP configs) checked by deterministic validation rules. |
| `architecture_diagram` | The learner needs a clean spatial overview of system topology, delegation flow, or multi-component boundaries (not a substitute for hands-on practice when rules or API shapes are the point). |
| `simulation_lab` | An existing built-in interactive simulator archetype (`agentic_loop`, hook execution, permission precedence, etc.) already models the mechanic dynamically. |
| `scenario_walkthrough` | A multi-stage architectural case requires branching prose decisions across sequential stages (keep total height disciplined—prefer `guess_and_run` or `change_a_fact` when comparing discrete settings or facts). |
| `concept_check` | Always required for the three **Lesson Quiz** questions (`quiz_asset_ids`), and appropriate on a Step only for a single focused diagnostic check where varying inputs would add no insight. |

### "Show me another way" rule

**"Show me another way" never opens a Request Lab or a What-if Lab** because an author writes their result tables, not the **Tutor**. On Steps that use a lab, "Show me another way" opens one of the five older kinds (and only opens a `simulation_lab` if its archetype is listed in that Step's `another_way_simulators`).

---

## 2. Spec Limits and Hard Rules

### 2.1 Numeric, schema, and layout limits

| Rule | Limit | Enforced by |
|---|---|---|
| Controls (`size`, `guess_and_run`) | `1`–`4` controls (`MAX_LAB_CONTROLS = 4`); at most `1` `number` control (`size` allows only `options` and `ticks`) | Zod schema |
| Options / ticks per control | `options`: `2`–`5` options (optional `stacked: true` for vertical cards); `ticks`: `1`–`6` boxes | Zod schema |
| Switchable facts (`change_a_fact`) | `1`–`5` sentences with `other` (`MAX_LAB_FACTS = 5`), within `3`–`5` total `sentences` and `3`–`4` `answers` | Zod schema |
| Combinations | `<= 64` (`MAX_LAB_COMBINATIONS = 64`), where each `number` range counts as `1` setting | Zod schema |
| Request code box height | Shows at most `14` lines (`MAX_CODE_BOX_LINES = 14`), then scrolls inside the box. In `size`, `(visible_parts + adds_parts) * 2 <= 14` (at most `7` parts visible at once) | UI + `size` Zod schema |
| One-line code fields | `<= 80` characters, no line breaks (`size` joined part line & `adds_parts[].code`; `order` `code` & `second_code`) | Zod schema |
| Text lengths | Labels/names (`LabLineSchema`): `1`–`160` chars, single line (no `\n`). Sentences (`LabSentenceSchema`): `1`–`400` chars. Multi-line code (`LabCodeSchema`): `1`–`2,000` chars | Zod schema |
| Widget height on screen | `<= 1,140 px` in **every** state (initial, post-send/run, solved, and with an error banner) at both `1512×850` and `1728×990` (Lesson column is `712 px` wide; visible Lesson area is `733 px` at `1512×850`) | `pnpm heights:check` + E2E / visual checks |
| Step `explain` length | `60`–`120` words (`explain.trim().split(/\s+/)`, including any inline code block) | Domain content tests |
| Step `learner` fields | `title`: `<= 60` chars; `starters`: exactly `3` strings; `asset_ids`: exactly `1` asset per Step | Zod schema + validator |

### 2.2 JSON validity and official-docs accuracy

- **Assistant replies MUST have `content` as a non-empty array of content blocks.** In `turns` (`replies[].code`), `build` (non-`error` outcomes), `size` (`results[].code`), and `order` (`first_request.code`, `second_request.code`), `code` must parse as JSON with `"role": "assistant"` and `"content": [{ "type": "text", "text": "..." }]` (or `tool_use` blocks). A bare string like `"content": "Hello"` fails schema validation.
- **User messages and build pieces:** In `turns`, `messages[].code` must parse as a JSON message with `"role": "user" | "assistant"` and `"content"`; `results[].message.code` must have `"role": "user"`. In `build`, `messages[].code` must parse as a JSON message and every `pieces[].code` must be valid JSON (a content block object).
- **Match official docs allowed by the Exam's contract.** Request Lab automatically displays `"Example reply"` once on the reply box. In What-if Lab, whenever a row quotes Claude, include `"Example reply"` in that row's `title` (e.g., `Example reply 1: ...` or `Example reply to the parent`). Error messages must match the documented Messages API / MCP error shapes (and any approved outside docs permitted for that **Exam**).
- **Exam Guide vs current docs:** Where an **Exam**'s official guide (such as the CCAR-F v1.2 Exam Guide for Architect Foundations) and current official docs differ (for example, `stop_reason` having nine documented values today vs the two/three highlighted in the guide, or MCP tool search deferring definitions by default), state both cleanly in two short sentences.

#### Per-Exam contracts, scope, and ID conventions

Introclaude prepares for four Anthropic **Exams**—Architect – Foundations (`ccar-f`), Developer – Foundations (`ccdv-f`), Architect – Professional (`ccar-p`), and Developer – Professional (`ccdv-p`)—with one **Course** per **Exam**. Exam identity, scope boundaries, allowed documentation sources, and structural identifiers are governed by the central Exam code registry (`src/lib/content/exam-registry.ts`), server-only versioned Exam contracts (`src/lib/content/exam-contracts.ts`, with one file per Professional exam beside it), and the content schemas (`src/lib/content/schemas.ts`):

- **Central Exam code normalization:** `exam_code` in `syllabus.yaml` is normalized case-insensitively with whitespace trimming (`CCA-F`, `CCAR-F`, and `ccar-f-v1.2` normalize to `ccar-f`; `CCDV-F` and `ccdv-f-v1.1` → `ccdv-f`; `CCAR-P` and `ccar-p-v1.1` → `ccar-p`; `CCDV-P` and `ccdv-p-v1.0` → `ccdv-p`). Unknown codes throw and never fall back to `ccar-f`.
- **Per-Exam scope gating & public-only validation:** Built-in CCAR-F §17 text exclusions (`SECTION_17_EXCLUSION_PATTERNS`) and the 8 exam-scoped URL-subtree rules apply **only** when `syllabus.yaml` normalizes to `ccar-f`. Non-`ccar-f` **Exams** (such as `ccdv-f`, `ccar-p`, and `ccdv-p`) may freely cover topics excluded from Architect Foundations—such as streaming/SSE (`text/event-stream`, `content_block_delta`), OAuth, or `CCAR-P`—and cite `source_refs` such as `exam-guide/ccar-p-v1.1` or `platform/messages-streaming`. Every **Exam** still enforces its own `syllabus.out_of_scope_rules` keywords and the site-wide `authored_content_forbidden` URL-subtree rule across both `source_refs` and URLs in text. Public-only subset validation (`pnpm content:cli validate --public-only --dir <dir>`) succeeds in a normal shell for any registered production **Exam** code from the registry and syllabus alone without requiring a registered contract entry yet (while direct contract lookups still throw on unregistered `(exam_code, guide_version)` pairs).
- **Course folders and syllabus fields:**
  - Architect Foundations keeps its assets in `content/assets/domain-1` through `content/assets/domain-5`. **Exams** have 5 to 8 **Exam Domains**; non-`ccar-f` **Exams** accept `<p>-d1` through `<p>-d8`.
  - **Per-Exam Course folders:** every non-`ccar-f` **Course** lives in `content/courses/<exam_code>/` and keeps its files in one folder per **Topic**: `lessons/<topic_id>/` and `assets/<topic_id>/`.
  - **Cross-domain Topics:** on non-`ccar-f` **Exams**, a **Topic**'s `task_statement_ids` may include **Task Statements** of other **Exam Domains**, as long as each one is listed in `syllabus.yaml`. On `ccar-f`, every **Task Statement** must belong to the **Topic**'s own **Exam Domain**.
  - **Earlier-Topic remediation:** on non-`ccar-f` **Exams** with `topic_study_order`, the `teaching_steps` of a graded question may link to a Step in the same **Topic** or in an earlier **Topic** of the study order, never a later one (`TEACHING_STEP_LATER_TOPIC`). On `ccar-f`, the linked Step must teach one of the question's **Task Statements**.
  - `topic_study_order` (optional on `syllabus.yaml`, never on the contract, with no default): when present, lists every `topic_id` in `topics` exactly once to define **Study Order** independently of **Exam Domain** order.
  - `learner_label` (single-line plain description of a **Task Statement**): omitted for `ccar-f`; **required** for non-`ccar-f` **Exams**, from the Exam contract or from `task_statements[]` in `syllabus.yaml`. When the contract has it, as `ccdv-f` does, leave it out of `syllabus.yaml`. **Task Statements** that are not on a contract, such as the made-up ones in Option C below, need it in `syllabus.yaml`. Validation reports `MISSING_TASK_STATEMENT_LEARNER_LABEL` when neither has it.
  - `out_of_scope_rules`: non-empty required for `ccar-f`; **may be empty (`[]`) for non-`ccar-f` Exams** when the **Exam** declares no separate syllabus-level out-of-scope rules.
  - **Explicit Task Statement → Exam Domain lookup:** Quick-check `examDomain` labels and guide-difference domains resolve from explicit syllabus/contract lookup rather than leading digits (`D1`–`D5` for `ccar-f` bare IDs; verbatim `domain_id` such as `ccdvf-d1`–`ccdvf-d8` for non-`ccar-f`). Unknown or missing IDs throw with zero fallback.

##### Prefixed ID rules (`<p>` = `ccdvf`, `ccarp`, or `ccdvp`)

| Entity | Architect Foundations (`ccar-f`) | Non-Architect Foundations **Exam** |
|---|---|---|
| **Exam Domain** (`domain_id`) | `d1` through `d5` | `<p>-d1` through `<p>-d8` |
| **Task Statement** (`task_statement_id`, `primary_task_statement_id`, `secondary_task_statement_ids`, `exam_objective`) | `1.1` through `5.6` (strict `1.1`–`5.9`) | `<p>-<slug>` (`[a-z0-9]+(?:-[a-z0-9]+)*`) |
| **Topic**, **Lesson**, Exam word, Guide difference, **Scenario** | Existing bare IDs (e.g., `topic-1-1`, `topic-1-1-lesson-1`) | `<p>-<slug>` |
| **Topic Test** (`form_id`, `stable_form_id`) | Existing bare IDs (e.g., `tt-1-1-end`) | `<p>-tt-<slug>` |
| **Mock Exam** (`form_id`, `stable_form_id`) | Existing bare IDs (`mock-exam-1`..`mock-exam-4`) | `<p>-mock-<N>` (`[1-9][0-9]*`, no leading zeros) |
| Graded question (`item_id`, `supersedes.item_id`) | Existing bare IDs | `<p>-q-<slug>-<NN>` (`[0-9]{2,}`, zero-padded) |
| Active question slot (`slot_id`) | Existing bare IDs | `<p>-slot-<slug>-<NN>` (`[0-9]{2,}`, zero-padded) |
| Widget asset (`asset_id`, `widget_asset_ids`, `quiz_asset_ids`, `beat.asset_ids`, `twin_of_asset_id`) | Existing bare IDs | `<p>_<slug>` (underscore prefix; `<slug>` uses `[a-z0-9]+(?:_[a-z0-9]+)*` with **no hyphens**) |
| **Teaching beat** (`beat_id`, `covers_beat_id`) | Plain slug unique within its **Lesson** | Plain slug unique within its **Lesson** (never exam-prefixed) |

- **60-character widget save-key cap and collision guard:** Surface save keys are `stage_<asset_id>` (for **Stage** widgets) and `inline_<asset_id>` (for `concept_check`). Using underscore-only `<p>_<slug>` keeps keys exact UAX #31 identifiers without character collapsing. Schema and load validation reject any widget whose `stage_<asset_id>` or `inline_<asset_id>` exceeds **60 characters** (max `asset_id` length: **53 chars** so both `stage_<asset_id>` and `inline_<asset_id>` stay `<= 60` chars) or collides with another widget's surface key in the release.
- **Clash guards on load:** On every entity ID field in the table above, non-`ccar-f` IDs must begin with their **Exam**'s prefix (`<p>-`, or `<p>_` for widgets), `ccar-f` IDs must never begin with any reserved prefix (`ccdvf-`, `ccdvf_`, `ccarp-`, `ccarp_`, `ccdvp-`, `ccdvp_`, `demof-`, `demof_`), and cross-exam ID mismatches fail validation.
- **Explicitly exempt internal IDs (never exam-prefixed):** `option_id` / `correct_option_id` / `selected_option_id` (opaque `[a-z][a-z0-9_]{5,31}` tokens such as `opt_k7m2p9x4`), lab-internal IDs (`[a-z][a-z0-9_]{0,39}`: controls, ticks, ranges, parts, rows, sentences, answers, rounds), widget-internal IDs (`check_id`, `stage_id`, `choice_id`, `next_stage_id`, `file_id`, validation rule IDs, config tab IDs, diagram node and edge IDs), `checked_facts[].id`, `out_of_scope_rules[].rule_id`, `artifact_id`, `course_id`, URL `slug` fields, and **Teaching beat** `beat_id` / `covers_beat_id` slugs.

#### Generated Exam contract reference

<!-- BEGIN:GENERATED_EXAM_CONTRACT_REFERENCE -->
_Generated from `src/lib/content/exam-registry.ts` and `src/lib/content/exam-contracts.ts` via `pnpm exec tsx scripts/generate-contract-reference.ts --write`. Do not edit by hand; test-only entries are excluded._

##### Registered production Exam codes

| Exam code | Live row | Short name | Full name | Entity prefix | Widget prefix | Accepted aliases | Registered contract(s) |
|---|---:|---|---|---|---|---|---|
| `ccar-f` | 1 | Architect – Foundations | Claude Certified Architect – Foundations | *(none)* | *(none)* | `CCA-F`, `CCAR-F`, `ccar-f-v1.2` | `CCAR-F v1.2` (`1.2`) |
| `ccdv-f` | 2 | Developer – Foundations | Claude Certified Developer – Foundations | `ccdvf-` | `ccdvf_` | `CCDV-F`, `ccdv-f-v1.1` | `CCDV-F v1.1` (`1.1`) |
| `ccar-p` | 3 | Architect – Professional | Claude Certified Architect – Professional | `ccarp-` | `ccarp_` | `CCAR-P`, `ccar-p-v1.1` | `CCAR-P v1.1` (`1.1`) |
| `ccdv-p` | 4 | Developer – Professional | Claude Certified Developer – Professional | `ccdvp-` | `ccdvp_` | `CCDV-P`, `ccdv-p-v1.0` | `CCDV-P v1.0` (`1.0`) |

##### `ccar-f` — Claude Certified Architect – Foundations (`CCAR-F v1.2`, guide `1.2`)

- **Identity & guide:** short name *Architect – Foundations*, live row `1`, prefixes bare (unprefixed), aliases `CCA-F`, `CCAR-F`, `ccar-f-v1.2`, [official guide](https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf) (doc slug `exam-guide/ccar-f-v1.2`, checked `2026-12-27`), prerequisite **Course**: none, guest **Lesson**: `topic-1-1-lesson-1`.
- **Course summary:** Interactive preparation course covering all five exam areas.
- **Inventory counts:** `5` **Exam Domains**, `30` **Task Statements**, `19` **Topics**, `38` **Lessons**, `22` **Topic Tests** (`162` items), mid/end split **Topics**: `topic-1-2`, `topic-3-1`, `topic-4-2`.
- **Mock Exam shape:** `4` **Mock Exams** × `60` questions (`60` scored, `120` min, pass mark `720/1000`), 4 **Scenarios** × 15 items = 240 total mock items, **Multiple-Response Questions**: disabled, required **Task Statements** per mock: `3.1`, `3.6`, `5.1`, planned slots: `mock-exam-1` (Mock exam 1), `mock-exam-2` (Mock exam 2), `mock-exam-3` (Mock exam 3), `mock-exam-4` (Mock exam 4), cold-baseline IDs: `mock-exam-1`.
- **Authoring targets & fee:** exam fee `$125`, cognitive mix `20%` foundational / `50%` applied / `30%` architectural, minimum `4` graded items per **Task Statement**, guessing cap: Topic Test max `3` correct; Mock Exam max `20` at `60` items (`20/60` ≈ 33.3% on smaller forms); bank / Lesson-set max rate `35%`.
- **Off-limits policy:** `syllabus.yaml` `out_of_scope_rules` required (non-empty), `"Not on the exam"` disclosure shown, `8` content-scanner rules, `8` exam-scoped URL-subtree rules, `7` **About the exam** exclusion items.
- **Grounding & eval:** `47` allowed documentation slugs, `12` sample-question fingerprints (values remain in the private repo), `30` golden retrieval queries.

| Domain ID | Code | Weight | Official name | Plain label | Planned topics | Objectives | Mock split |
|---|---|---:|---|---|---:|---|---:|
| `d1` | `D1` | 27% | Agentic Architecture & Orchestration | How agents work, alone and in teams | 4 | `1.1–1.7` | 16 |
| `d2` | `D2` | 18% | Tool Design & MCP Integration | Giving Claude tools it can use without mistakes | 4 | `2.1–2.5` | 11 |
| `d3` | `D3` | 20% | Claude Code Configuration & Workflows | Setting up Claude Code for a real project | 4 | `3.1–3.6` | 12 |
| `d4` | `D4` | 20% | Prompt Engineering & Structured Output | Asking clearly and getting answers you can use | 4 | `4.1–4.6` | 12 |
| `d5` | `D5` | 15% | Context Management & Reliability | Keeping long tasks on track | 3 | `5.1–5.6` | 9 |

**Task Statements by Exam Domain:**

- `d1` (7): `1.1`, `1.2`, `1.3`, `1.4`, `1.5`, `1.6`, `1.7`
- `d2` (5): `2.1`, `2.2`, `2.3`, `2.4`, `2.5`
- `d3` (6): `3.1`, `3.2`, `3.3`, `3.4`, `3.5`, `3.6`
- `d4` (6): `4.1`, `4.2`, `4.3`, `4.4`, `4.5`, `4.6`
- `d5` (6): `5.1`, `5.2`, `5.3`, `5.4`, `5.5`, `5.6`

**Content-scanner rule IDs (8):** `sec17_third_party_cloud_providers`, `sec17_voice_and_audio`, `sec17_admin_enterprise_iam_sso_billing`, `sec17_non_ccaf_exams`, `sec17_streaming_and_sse`, `sec17_vision_multimodal_computer_use`, `sec17_embeddings_and_finetuning`, `sec17_oauth_and_mcp_hosting`

**Exam-scoped URL-subtree rule IDs (8):** `sec17_third_party_cloud_providers`, `sec17_voice_and_audio`, `sec17_admin_enterprise_iam_sso_billing`, `sec17_non_ccaf_exams`, `sec17_streaming_and_sse`, `sec17_vision_multimodal_computer_use`, `sec17_embeddings_and_finetuning`, `sec17_remote_mcp_hosting`

**About the exam exclusion IDs (7):** `sec17_third_party_cloud_hosts`, `sec17_api_auth_billing_admin`, `sec17_model_internals_training_benchmarks`, `sec17_voice_vision_computer_use`, `sec17_streaming_caching_tokens_embeddings`, `sec17_frameworks_and_mcp_hosting`, `scope_ccar_p_and_non_v1`

**Exam word patterns (5):** `deterministic`, `probabilistic`, `orthogonal`, `brittle`, `DAG`

**Allowed documentation slugs (47):** `exam-guide/ccar-f-v1.2`, `agent-sdk/hooks`, `claude-code/hooks`, `claude-code/hooks-guide`, `agent-sdk/agent-loop`, `agent-sdk/overview`, `agent-sdk/permissions`, `agent-sdk/user-input`, `agent-sdk/subagents`, `claude-code/sub-agents`, `agent-sdk/sessions`, `platform/handling-stop-reasons`, `platform/how-tool-use-works`, `platform/define-tools`, `platform/handle-tool-calls`, `platform/tool-search-tool`, `claude-code/mcp`, `agent-sdk/mcp`, `claude-code/tools-reference`, `mcp/spec-server-tools`, `mcp/spec-server-resources`, `mcp/architecture-overview`, `claude-code/memory`, `claude-code/settings`, `claude-code/permissions`, `claude-code/skills`, `claude-code/common-workflows`, `claude-code/best-practices`, `claude-code/headless`, `claude-code/code-review-customize`, `claude-code/github-actions`, `platform/prompt-engineering-be-clear`, `platform/prompt-engineering-xml-tags`, `platform/multishot-prompting`, `platform/structured-outputs`, `platform/structured-outputs-troubleshooting`, `platform/chain-prompts`, `platform/batch-processing`, `platform/reduce-hallucinations`, `platform/compaction`, `platform/preserved-thinking-prefix-checks`, `claude-code/context-window`, `platform/citations`, `platform/prompt-caching-overview`, `anthropic-research/building-effective-agents`, `anthropic-research/multi-agent-research-system`, `anthropic-articles/effective-context-engineering`

##### `ccdv-f` — Claude Certified Developer – Foundations (`CCDV-F v1.1`, guide `1.1`)

- **Identity & guide:** short name *Developer – Foundations*, live row `2`, prefixes `ccdvf-` (entities), `ccdvf_` (widgets), aliases `CCDV-F`, `ccdv-f-v1.1`, [official guide](https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161303/Claude_Certified_Developer_-_Foundations_Exam_Guide_Updated_Dec_7.pdf) (doc slug `exam-guide/ccdv-f-v1.1`, checked `2026-12-27`), prerequisite **Course**: none, guest **Lesson**: `topic-1-1-lesson-1`.
- **Course summary:** Interactive preparation course covering all eight exam areas.
- **Inventory counts:** `8` **Exam Domains**, `24` **Task Statements**, `11` **Topics**, `50` **Lessons**, `11` **Topic Tests** (`98` items), mid/end split **Topics**: *(none)*.
- **Mock Exam shape:** `2` **Mock Exams** × `70` questions (`60` scored, `120` min, pass mark `720/1000`), flat (140 total mock items; **Scenarios** disabled), **Multiple-Response Questions**: disabled, required **Task Statements** per mock: *(none)*, planned slots: *(published forms only)*, cold-baseline IDs: *(none)*.
- **Authoring targets & fee:** exam fee `$125`, cognitive mix `20%` foundational / `50%` applied / `30%` architectural, minimum `4` graded items per **Task Statement**, guessing cap: single-answer `30%` rounded up per form and `30%` bank rate.
- **Off-limits policy:** `syllabus.yaml` `out_of_scope_rules` optional (may be empty `[]`), `"Not on the exam"` disclosure hidden, `0` content-scanner rules, `0` exam-scoped URL-subtree rules, `0` **About the exam** exclusion items.
- **Grounding & eval:** `176` allowed documentation slugs, `3` sample-question fingerprints (values remain in the private repo), `242` golden retrieval queries.
- **Per-skill Mock Exam floor:** at least `3` active questions per **Task Statement** across all **Mock Exams** combined.
- **Exam Domain bar labels:** `ccdvf-d1` Agents, `ccdvf-d2` Apps, `ccdvf-d3` Code, `ccdvf-d4` Testing, `ccdvf-d5` Models, `ccdvf-d6` Prompts, `ccdvf-d7` Security, `ccdvf-d8` Tools.

| Domain ID | Code | Weight | Official name | Plain label | Planned topics | Objectives | Mock split |
|---|---|---:|---|---|---:|---|---:|
| `ccdvf-d1` | `D1` | 17% | Agents and Workflows | How to build agents that stay on course | 2 | — | `ccdvf-mock-1`: 12, `ccdvf-mock-2`: 12 |
| `ccdvf-d2` | `D2` | 20% | Applications and Integration | Putting Claude into a real app | 2 | — | `ccdvf-mock-1`: 14, `ccdvf-mock-2`: 14 |
| `ccdvf-d3` | `D3` | 8% | Claude Code | Setting up Claude Code for you and your team | 1 | — | `ccdvf-mock-1`: 6, `ccdvf-mock-2`: 5 |
| `ccdvf-d4` | `D4` | 10% | Eval, Testing, and Debugging | Finding out what goes wrong, and proving a fix | 1 | — | `ccdvf-mock-1`: 7, `ccdvf-mock-2`: 7 |
| `ccdvf-d5` | `D5` | 12% | Model Selection and Optimization | Choosing a model and keeping the bill small | 1 | — | `ccdvf-mock-1`: 8, `ccdvf-mock-2`: 9 |
| `ccdvf-d6` | `D6` | 15% | Prompt and Context Engineering | Asking clearly and getting answers you can use | 2 | — | `ccdvf-mock-1`: 10, `ccdvf-mock-2`: 11 |
| `ccdvf-d7` | `D7` | 8% | Security and Safety | Keeping attackers and leaks out | 1 | — | `ccdvf-mock-1`: 6, `ccdvf-mock-2`: 5 |
| `ccdvf-d8` | `D8` | 10% | Tools and MCP | Giving Claude tools, skills and servers | 1 | — | `ccdvf-mock-1`: 7, `ccdvf-mock-2`: 7 |

**Task Statements by Exam Domain:**

- `ccdvf-d1` (3): `ccdvf-architecture-and-runtime-selection`, `ccdvf-agent-sdk-construction-and-hooks`, `ccdvf-agent-pattern-diagnosis`
- `ccdvf-d2` (4): `ccdvf-messages-api-mechanics`, `ccdvf-application-boundary-and-surface-behavior`, `ccdvf-configuration-and-sdlc-integration`, `ccdvf-integration-resilience`
- `ccdvf-d3` (2): `ccdvf-claude-code-operation`, `ccdvf-claude-code-customization-and-extension`
- `ccdvf-d4` (2): `ccdvf-evaluation-design`, `ccdvf-failure-mode-diagnosis`
- `ccdvf-d5` (3): `ccdvf-generation-mechanics-and-model-options`, `ccdvf-model-tier-selection-and-release-planning`, `ccdvf-cost-diagnosis-and-optimization`
- `ccdvf-d6` (4): `ccdvf-context-management-for-long-running-sessions`, `ccdvf-prompt-revision`, `ccdvf-structured-output-and-defensive-parsing`, `ccdvf-grounding-and-source-citation`
- `ccdvf-d7` (3): `ccdvf-prompt-injection-and-jailbreak-defense`, `ccdvf-deterministic-guardrails-and-least-privilege`, `ccdvf-api-key-and-credential-handling`
- `ccdvf-d8` (3): `ccdvf-tool-design-and-response-shaping`, `ccdvf-mcp-server-development-and-integration`, `ccdvf-capability-mechanism-selection`

| Task Statement ID | Exam Domain | Official guide name | Plain `learner_label` |
|---|---|---|---|
| `ccdvf-architecture-and-runtime-selection` | `ccdvf-d1` | Architecture and Runtime Selection | Choose between fixed steps and an agent, and decide who runs it |
| `ccdvf-agent-sdk-construction-and-hooks` | `ccdvf-d1` | Agent SDK Construction and Hooks | Build an agent in code, with hooks for the rules that must hold |
| `ccdvf-agent-pattern-diagnosis` | `ccdvf-d1` | Agent Pattern Diagnosis | Find out why an agent forgets, goes in circles or stops too early |
| `ccdvf-messages-api-mechanics` | `ccdvf-d2` | Messages API Mechanics | Build requests to Claude and read its replies |
| `ccdvf-application-boundary-and-surface-behavior` | `ccdvf-d2` | Application Boundary and Surface Behavior | Know what reaches Claude and which instructions it follows |
| `ccdvf-configuration-and-sdlc-integration` | `ccdvf-d2` | Configuration and SDLC Integration | Set up versions, settings and CI so that a change brings no surprise |
| `ccdvf-integration-resilience` | `ccdvf-d2` | Integration Resilience | Handle broken streams, API errors and file uploads |
| `ccdvf-claude-code-operation` | `ccdvf-d3` | Claude Code Operation | Use Claude Code in the right place with the right permissions |
| `ccdvf-claude-code-customization-and-extension` | `ccdvf-d3` | Claude Code Customization and Extension | Turn a team's routine into a rule file, skill, hook or plugin |
| `ccdvf-evaluation-design` | `ccdvf-d4` | Evaluation Design | Measure if your app's answers are good |
| `ccdvf-failure-mode-diagnosis` | `ccdvf-d4` | Failure-Mode Diagnosis | Find out what went wrong, and if it was your code or Claude |
| `ccdvf-generation-mechanics-and-model-options` | `ccdvf-d5` | Generation Mechanics and Model Options | Give Claude the thinking and the room that a task needs |
| `ccdvf-model-tier-selection-and-release-planning` | `ccdvf-d5` | Model Tier Selection and Release Planning | Choose a model and plan the move to the next one |
| `ccdvf-cost-diagnosis-and-optimization` | `ccdvf-d5` | Cost Diagnosis and Optimization | Find what makes the bill big and cut it |
| `ccdvf-context-management-for-long-running-sessions` | `ccdvf-d6` | Context Management for Long-Running Sessions | Keep a long chat from filling up |
| `ccdvf-prompt-revision` | `ccdvf-d6` | Prompt Revision | Fix a prompt and prove that it stays fixed |
| `ccdvf-structured-output-and-defensive-parsing` | `ccdvf-d6` | Structured Output and Defensive Parsing | Check Claude's data before your code uses it |
| `ccdvf-grounding-and-source-citation` | `ccdvf-d6` | Grounding and Source Citation | Answer only from given documents, and name the source |
| `ccdvf-prompt-injection-and-jailbreak-defense` | `ccdvf-d7` | Prompt Injection and Jailbreak Defense | Stop a stranger's text from giving Claude orders |
| `ccdvf-deterministic-guardrails-and-least-privilege` | `ccdvf-d7` | Deterministic Guardrails and Least Privilege | Block dangerous actions in code, whatever Claude is told |
| `ccdvf-api-key-and-credential-handling` | `ccdvf-d7` | API Key and Credential Handling | Keep API keys out of the wrong hands |
| `ccdvf-tool-design-and-response-shaping` | `ccdvf-d8` | Tool Design and Response Shaping | Write tools that Claude picks and uses well |
| `ccdvf-mcp-server-development-and-integration` | `ccdvf-d8` | MCP Server Development and Integration | Build an MCP server and connect it to Claude |
| `ccdvf-capability-mechanism-selection` | `ccdvf-d8` | Capability Mechanism Selection | Choose between a built-in tool, your own tool, a skill and a server |

**Authoring rules for `ccdv-f`:**

- **Folder:** `content/courses/ccdv-f/`. Put a **Lesson** in `lessons/<topic_id>/<lesson_id>.yaml` and its widgets in `assets/<topic_id>/<asset_id>.yaml`, then list both files in `release-manifest.yaml` under the comment for that **Topic**.
- **ID prefixes:** every **Exam Domain**, **Task Statement**, **Topic**, **Lesson**, form and question ID starts with `ccdvf-` and uses hyphens. Every widget `asset_id` starts with `ccdvf_` and uses underscores only. A `beat_id` has no prefix.
- **60-character save keys:** `stage_<asset_id>` and `inline_<asset_id>` must each be 60 characters or fewer, so an `asset_id` has at most 53 characters. Example: `ccdvf_stream_lab` gives `stage_ccdvf_stream_lab` and `inline_ccdvf_stream_lab`.
- **Plain labels:** each `learner_label` in the table above lives on this contract. Do not repeat it in `syllabus.yaml`.
- **Study order:** `topic_study_order` in `syllabus.yaml` lists every `topic_id` once, in the order Learners study them. `topics` stays in guide order.
- **Cross-domain Topics:** a **Topic** belongs to one **Exam Domain**, but its `task_statement_ids` may name **Task Statements** of other **Exam Domains**. Each one must be in `syllabus.yaml`. A question counts toward the **Exam Domain** of its own `primary_task_statement_id`.
- **Earlier-Topic remediation:** the `teaching_steps` of a graded question may point to a Step in the same **Topic** or in an earlier **Topic** of `topic_study_order`. A later **Topic**, an unknown ID, a repeated link or no link blocks the release.
- **Check your work:** `pnpm content:cli validate --exam ccdv-f --public-only` must print `"ok": true`.
- **Hidden Course:** `--release-profile hidden_course` on `publish` and `activate` skips the full inventory counts and the rule that every **Topic** has a **Lesson**. `full_course` and `open-course` enforce both.

**Allowed documentation slugs (176):** `exam-guide/ccdv-f-v1.1`, `agent-sdk/agent-loop`, `agent-sdk/overview`, `platform/handling-stop-reasons`, `platform/handle-tool-calls`, `platform/how-tool-use-works`, `anthropic-research/building-effective-agents`, `platform/working-with-messages`, `platform/files`, `platform/messages-create`, `platform/server-tools`, `platform/vision`, `platform/pdf-support`, `platform/streaming`, `platform/strict-tool-use`, `platform/handle-streaming-refusals`, `platform/handle-errors`, `platform/errors`, `platform/rate-limits`, `platform/server-side-fallback`, `claude-code/model-config`, `platform/refusals-and-fallback`, `platform/refusals-and-fallback-troubleshooting`, `platform/troubleshooting-tool-use`, `claude-code/debug-your-config`, `claude-code/claude-code-on-the-web`, `claude-code/platforms`, `claude-code/permission-modes`, `claude-code/remote-control`, `claude-code/cloud-environments`, `claude-code/desktop`, `claude-code/mobile`, `claude-code/sessions`, `claude-code/checkpointing`, `claude-code/quickstart`, `claude-code/features-overview`, `claude-code/plugins-overview`, `claude-code/plugins-create`, `claude-code/plugins-components`, `claude-code/plugins-manifest-reference`, `claude-code/plugins-publish`, `claude-code/plugins-create-marketplace`, `claude-code/plugins-install`, `claude-code/memory`, `claude-code/best-practices`, `claude-code/context-window`, `claude-code/settings`, `claude-code/permissions`, `claude-code/hooks`, `claude-code/hooks-guide`, `claude-code/skills`, `claude-code/sub-agents`, `platform/programmatic-tool-calling`, `platform/parallel-tool-use`, `anthropic-research/writing-tools-for-agents`, `platform/tool-use-overview`, `mcp/server-concepts`, `mcp/build-server`, `mcp/inspector`, `mcp/stdio`, `mcp/streamable-http`, `mcp/authorization`, `mcp/security-best-practices`, `platform/mcp-connector`, `platform/tool-reference`, `platform/agent-skills-overview`, `platform/define-tools`, `platform/tool-search-tool`, `claude-code/mcp`, `agent-sdk/mcp`, `claude-code/tools-reference`, `mcp/spec-server-tools`, `mcp/architecture-overview`, `platform/structured-outputs`, `platform/structured-outputs-schema-rules`, `platform/prompt-engineering-be-clear`, `platform/prompt-engineering-xml-tags`, `claude-code/code-review-customize`, `platform/multishot-prompting`, `platform/reduce-hallucinations`, `platform/chain-prompts`, `platform/claude-prompting-best-practices`, `platform/structured-outputs-earlier-models`, `platform/structured-outputs-sdk-helpers`, `platform/fine-grained-tool-streaming`, `platform/structured-outputs-troubleshooting`, `platform/citations`, `platform/prompt-caching-overview`, `platform/search-results`, `platform/customer-support-chat`, `platform/glossary`, `anthropic-research/contextual-retrieval`, `platform/compaction-on-demand`, `platform/context-windows`, `platform/context-editing`, `platform/manage-tool-context`, `platform/preserved-thinking-prefix-checks`, `anthropic-articles/effective-context-engineering`, `agent-sdk/subagents`, `claude-code/common-workflows`, `platform/compaction`, `claude-code/workflows`, `agent-sdk/observability`, `platform/managed-agents-secure-deployment-monitoring`, `platform/managed-agents-multiagent-orchestration`, `agent-sdk/session-storage`, `platform/api-and-data-retention`, `platform/managed-agents-overview`, `agent-sdk/hosting`, `platform/managed-agents-migration`, `platform/managed-agents-choosing-an-environment`, `agent-sdk/secure-deployment`, `anthropic-research/multi-agent-research-system`, `agent-sdk/hooks`, `agent-sdk/sessions`, `platform/tool-runner`, `agent-sdk/claude-code-features`, `agent-sdk/modifying-system-prompts`, `platform/memory-tool`, `anthropic-research/effective-harnesses-for-long-running-agents`, `platform/managed-agents-session-observability`, `platform/managed-agents-memory`, `agent-sdk/user-input`, `agent-sdk/permissions`, `platform/develop-tests`, `anthropic-research/demystifying-evals-for-ai-agents`, `claude-code/eval-builder`, `anthropic-research/statistical-approach-to-model-evals`, `claude-code/plugin-evals`, `platform/increase-consistency`, `platform/prompt-engineering-overview`, `platform/optimizing-for-cost-and-intelligence`, `platform/model-deprecations`, `platform/api-migration-2026-10-21`, `platform/tool-use-with-prompt-caching`, `platform/batch-processing`, `platform/mid-conversation-system-messages`, `platform/system-prompts-release-notes`, `claude-code/headless`, `claude-code/github-actions`, `platform/model-ids-and-versions`, `platform/managed-agents-agent-setup`, `platform/managed-agents-sessions`, `claude-code/plugins-dependencies`, `platform/thinking-configuration`, `platform/thinking-troubleshooting`, `platform/effort`, `platform/thinking`, `platform/thinking-comparing-effort-levels`, `platform/thinking-adaptive`, `platform/thinking-context-and-caching`, `platform/choosing-a-model`, `platform/models-overview`, `platform/reduce-latency`, `platform/pricing`, `platform/usage-cost-analytics-api`, `platform/task-budgets`, `platform/managed-agents-budgets`, `platform/mitigate-jailbreaks`, `platform/managed-agents-secure-deployment`, `platform/managed-agents-secure-deployment-risks`, `platform/web-fetch-tool`, `platform/prompting-claude-sonnet-5-6`, `platform/reduce-prompt-leak`, `claude-code/sandboxing`, `claude-code/sandbox-environments`, `platform/bash-tool`, `platform/usage-cost-api`, `help-center/compromised-api-key`, `help-center/api-key-best-practices`, `platform/authentication`, `platform/api-keys`, `platform/admin-api-keys`, `platform/workspaces`, `platform/typescript-sdk`, `platform/get-api-key`

##### `ccar-p` — Claude Certified Architect – Professional (`CCAR-P v1.1`, guide `1.1`)

- **Identity & guide:** short name *Architect – Professional*, live row `3`, prefixes `ccarp-` (entities), `ccarp_` (widgets), aliases `CCAR-P`, `ccar-p-v1.1`, [official guide](https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161304/Claude_Certified_Architect_-_Professional_Exam_Guide_Updated_Dec_7.pdf) (doc slug `exam-guide/ccar-p-v1.1`, checked `2027-01-01`), prerequisite **Course**: `ccar-f`, guest **Lesson**: `ccarp-who-does-each-part`.
- **Course summary:** Interactive preparation course covering all seven exam areas.
- **Inventory counts:** `7` **Exam Domains**, `39` **Task Statements**, `11` **Topics**, `45` **Lessons**, `11` **Topic Tests** (`92` items), mid/end split **Topics**: *(none)*.
- **Mock Exam shape:** `2` **Mock Exams** × `70` questions (`60` scored, `120` min, pass mark `720/1000`), flat (140 total mock items; **Scenarios** disabled), **Multiple-Response Questions**: disabled, required **Task Statements** per mock: *(none)*, planned slots: *(published forms only)*, cold-baseline IDs: *(none)*.
- **Authoring targets & fee:** exam fee `$175`, cognitive mix `20%` foundational / `50%` applied / `30%` architectural, minimum `4` graded items per **Task Statement**, guessing cap: single-answer `30%` rounded up per form and `30%` bank rate.
- **Off-limits policy:** `syllabus.yaml` `out_of_scope_rules` optional (may be empty `[]`), `"Not on the exam"` disclosure hidden, `0` content-scanner rules, `0` exam-scoped URL-subtree rules, `0` **About the exam** exclusion items.
- **Grounding & eval:** the official guide and the pages of each **Topic** below, `3` sample-question fingerprints (values remain in the private repo), and the golden retrieval queries of each **Topic** that has pages.
- **Per-skill Mock Exam floor:** at least `3` active questions per **Task Statement** across all **Mock Exams** combined.
- **Exam Domain bar labels:** `ccarp-d1` Design, `ccarp-d2` Models, `ccarp-d3` Connect, `ccarp-d4` Testing, `ccarp-d5` Safety, `ccarp-d6` Handover, `ccarp-d7` Teams.

| Domain ID | Code | Weight | Official name | Plain label | Planned topics | Objectives | Mock split |
|---|---|---:|---|---|---:|---|---:|
| `ccarp-d1` | `D1` | 18% | Solution Design and Architecture | Choosing the right design | 2 | — | `ccarp-mock-1`: 13, `ccarp-mock-2`: 12 |
| `ccarp-d2` | `D2` | 13% | Claude Models, Prompting, and Context Engineering | Choosing a model and what to send it | 1 | — | `ccarp-mock-1`: 9, `ccarp-mock-2`: 9 |
| `ccarp-d3` | `D3` | 21% | Integration | Connecting Claude to your systems | 2 | — | `ccarp-mock-1`: 15, `ccarp-mock-2`: 15 |
| `ccarp-d4` | `D4` | 17% | Evaluation, Testing, and Optimization | Testing, fixing and speeding up an app | 2 | — | `ccarp-mock-1`: 12, `ccarp-mock-2`: 12 |
| `ccarp-d5` | `D5` | 16% | Governance, Safety, and Risk Management | Keeping it safe, fair and within the rules | 2 | — | `ccarp-mock-1`: 11, `ccarp-mock-2`: 11 |
| `ccarp-d6` | `D6` | 7% | Stakeholder Communication and Lifecycle Management | Explaining a design and handing it over | 1 | — | `ccarp-mock-1`: 5, `ccarp-mock-2`: 5 |
| `ccarp-d7` | `D7` | 8% | Developer Productivity and Operational Enablement | Claude Code for many teams | 1 | — | `ccarp-mock-1`: 5, `ccarp-mock-2`: 6 |

**Task Statements by Exam Domain:**

- `ccarp-d1` (6): `ccarp-delegation-between-claude-and-humans`, `ccarp-end-to-end-architecture-evaluation`, `ccarp-architectural-pattern-selection`, `ccarp-orchestrator-and-subagent-decomposition`, `ccarp-value-based-architectural-decisions`, `ccarp-deployment-surface-and-agent-runtime-selection`
- `ccarp-d2` (6): `ccarp-model-tier-selection`, `ccarp-system-prompt-diagnosis-and-revision`, `ccarp-prompting-technique-selection`, `ccarp-context-composition-and-token-economics`, `ccarp-cache-breakpoints-and-reusable-packaging`, `ccarp-reasoning-effort-and-context-lifecycle`
- `ccarp-d3` (8): `ccarp-least-privilege-tool-configuration`, `ccarp-authentication-and-authorization-posture`, `ccarp-relieving-the-binding-performance-constraint`, `ccarp-instrumentation-and-monitoring-gaps`, `ccarp-retrieval-architecture-selection`, `ccarp-connection-mechanism-selection`, `ccarp-progressive-discovery-vs-monolithic-context-loading`, `ccarp-production-reliability-controls`
- `ccarp-d4` (7): `ccarp-evaluation-coverage-gaps`, `ccarp-deriving-evaluations-from-business-processes`, `ccarp-llm-as-judge-design-and-bias`, `ccarp-experimental-design-for-configuration-comparison`, `ccarp-root-cause-isolation-from-logs-and-traces`, `ccarp-cost-and-latency-optimization`, `ccarp-model-version-migration`
- `ccarp-d5` (6): `ccarp-guardrail-placement`, `ccarp-prompt-injection-surface-and-controls`, `ccarp-assess-and-rank-risks`, `ccarp-human-in-the-loop-checkpoints`, `ccarp-architectural-controls-for-compliance-obligations`, `ccarp-bias-source-identification-and-mitigation`
- `ccarp-d6` (3): `ccarp-unsupportable-commitments-in-requirements-and-slas`, `ccarp-architecture-decision-records`, `ccarp-operational-handoff-completeness`
- `ccarp-d7` (3): `ccarp-packaging-and-distributing-claude-code-workflows`, `ccarp-agent-sdk-and-claude-code-configuration`, `ccarp-accountability-for-ai-generated-code`

| Task Statement ID | Exam Domain | Official guide name | Plain `learner_label` |
|---|---|---|---|
| `ccarp-delegation-between-claude-and-humans` | `ccarp-d1` | Task Delegation Between Claude and Humans | Decide which parts Claude handles, which need a person and who answers |
| `ccarp-end-to-end-architecture-evaluation` | `ccarp-d1` | End-to-End Architecture Evaluation | Check a whole design for scale, upkeep and access, and find what breaks first |
| `ccarp-architectural-pattern-selection` | `ccarp-d1` | Architectural Pattern Selection | Choose between one call, fixed steps, an agent and a shared Skill |
| `ccarp-orchestrator-and-subagent-decomposition` | `ccarp-d1` | Orchestrator and Subagent Decomposition | Split work across a lead agent and helpers so you can trace and recover |
| `ccarp-value-based-architectural-decisions` | `ccarp-d1` | Value-Based Architectural Decisions | Pick the design that pays off within your cost and speed limits |
| `ccarp-deployment-surface-and-agent-runtime-selection` | `ccarp-d1` | Deployment Surface and Agent Runtime Selection | Choose which cloud and runtime run Claude under your data and ops rules |
| `ccarp-model-tier-selection` | `ccarp-d2` | Model Tier Selection | Choose the cheapest model that meets every speed, quality and data rule |
| `ccarp-system-prompt-diagnosis-and-revision` | `ccarp-d2` | System Prompt Diagnosis and Revision | Find what is missing in a system prompt and tighten it without breaking good cases |
| `ccarp-prompting-technique-selection` | `ccarp-d2` | Prompting Technique Selection | Match the prompting method to the failure without wasting tokens |
| `ccarp-context-composition-and-token-economics` | `ccarp-d2` | Context Composition and Token Economics | Measure where tokens and cache spend go, and trim what doesn't help |
| `ccarp-cache-breakpoints-and-reusable-packaging` | `ccarp-d2` | Cache Breakpoints and Reusable Packaging | Put stable text first, place cache marks and reuse shared Skills |
| `ccarp-reasoning-effort-and-context-lifecycle` | `ccarp-d2` | Reasoning Effort and Context Lifecycle | Tune thinking effort and keep long agent runs sharp without filling up |
| `ccarp-least-privilege-tool-configuration` | `ccarp-d3` | Least-Privilege Tool Configuration | Give an agent only the tools its job needs and keep the tool list small |
| `ccarp-authentication-and-authorization-posture` | `ccarp-d3` | Authentication and Authorization Posture | Check who is calling at every hop and keep keys and rights tightly scoped |
| `ccarp-relieving-the-binding-performance-constraint` | `ccarp-d3` | Relieving the Binding Performance Constraint | Fix the quality or speed limit holding the app back without hurting the other |
| `ccarp-instrumentation-and-monitoring-gaps` | `ccarp-d3` | Instrumentation and Monitoring Gaps | Add traces, logs and checks so silent failures don't go unnoticed |
| `ccarp-retrieval-architecture-selection` | `ccarp-d3` | Retrieval Architecture Selection | Choose between full context, a search index and agent search, and handle misses |
| `ccarp-connection-mechanism-selection` | `ccarp-d3` | Connection Mechanism Selection | Choose between MCP, direct API or CLI calls and agent handoffs |
| `ccarp-progressive-discovery-vs-monolithic-context-loading` | `ccarp-d3` | Progressive Discovery vs. Monolithic Context Loading | Decide when to send a short list first and when to load everything up front |
| `ccarp-production-reliability-controls` | `ccarp-d3` | Production Reliability Controls | Handle rate limits, retries, timeouts and outages without doing work twice |
| `ccarp-evaluation-coverage-gaps` | `ccarp-d4` | Evaluation Coverage Gaps | Spot which quality, speed, cost or safety check a test suite missed |
| `ccarp-deriving-evaluations-from-business-processes` | `ccarp-d4` | Deriving Evaluations from Business Processes | Turn real business failure costs into clear pass marks before you ship |
| `ccarp-llm-as-judge-design-and-bias` | `ccarp-d4` | LLM-as-Judge Design and Bias | Test a model grader against human labels and fix bias or drift |
| `ccarp-experimental-design-for-configuration-comparison` | `ccarp-d4` | Experimental Design for Configuration Comparison | Compare two prompts or models fairly within your sample and cost budget |
| `ccarp-root-cause-isolation-from-logs-and-traces` | `ccarp-d4` | Root-Cause Isolation from Logs and Traces | Trace a broken answer back to the prompt, search, tool or model that caused it |
| `ccarp-cost-and-latency-optimization` | `ccarp-d4` | Cost and Latency Optimization | Find what drives the bill or wait time and cut it without losing quality |
| `ccarp-model-version-migration` | `ccarp-d4` | Model Version Migration | Plan a move to a newer model using retirement dates and regression checks |
| `ccarp-guardrail-placement` | `ccarp-d5` | Guardrail Placement | Put each safeguard where misuse must pass without blocking honest users |
| `ccarp-prompt-injection-surface-and-controls` | `ccarp-d5` | Prompt Injection Surface and Controls | Stop untrusted documents, tool outputs or Skills from giving Claude orders |
| `ccarp-assess-and-rank-risks` | `ccarp-d5` | Risk Assessment and Ranking | List how a system can fail or be abused and rank the biggest risks first |
| `ccarp-human-in-the-loop-checkpoints` | `ccarp-d5` | Human-in-the-Loop Checkpoints | Pause for a person before actions that can't be undone without stalling routine work |
| `ccarp-architectural-controls-for-compliance-obligations` | `ccarp-d5` | Architectural Controls for Compliance Obligations | Match data residency, retention, privacy and audit rules to real technical controls |
| `ccarp-bias-source-identification-and-mitigation` | `ccarp-d5` | Bias Source Identification and Mitigation | Find whether unequal answers come from the data, the prompt or the test, and fix it |
| `ccarp-unsupportable-commitments-in-requirements-and-slas` | `ccarp-d6` | Unsupportable Commitments in Requirements and SLAs | Spot promises a Claude design cannot keep and change the promise or the design |
| `ccarp-architecture-decision-records` | `ccarp-d6` | Architecture Decision Records | Write down why you picked a design, what you rejected and what risk remains |
| `ccarp-operational-handoff-completeness` | `ccarp-d6` | Operational Handoff Completeness | Hand over the assumptions, dependencies and runbook a team needs to run the app |
| `ccarp-packaging-and-distributing-claude-code-workflows` | `ccarp-d7` | Packaging and Distributing Claude Code Workflows | Package a team's Claude Code setup, roll it out and lock the rules centrally |
| `ccarp-agent-sdk-and-claude-code-configuration` | `ccarp-d7` | Agent SDK and Claude Code Configuration | Pick permission modes, hooks and helper limits so unattended runs stay safe |
| `ccarp-accountability-for-ai-generated-code` | `ccarp-d7` | Accountability for AI-Generated Code | Set code-review rules that keep a person responsible for AI-written changes |

**Authoring rules for `ccar-p`:**

- **Folder:** `content/courses/ccar-p/`. Put a **Lesson** in `lessons/<topic_id>/<lesson_id>.yaml` and its widgets in `assets/<topic_id>/<asset_id>.yaml`, then list both files in `release-manifest.yaml` under the comment for that **Topic**.
- **ID prefixes:** every **Exam Domain**, **Task Statement**, **Topic**, **Lesson**, form and question ID starts with `ccarp-` and uses hyphens. Every widget `asset_id` starts with `ccarp_` and uses underscores only. A `beat_id` has no prefix.
- **60-character save keys:** `stage_<asset_id>` and `inline_<asset_id>` must each be 60 characters or fewer, so an `asset_id` has at most 53 characters. Example: `ccarp_stream_lab` gives `stage_ccarp_stream_lab` and `inline_ccarp_stream_lab`.
- **Official pages:** list every page that a **Topic** cites in its own block of `src/lib/content/ccar-p-contract.ts`. The same page may stand in several blocks.
- **Plain labels:** each `learner_label` in the table above lives on this contract. Do not repeat it in `syllabus.yaml`.
- **Study order:** `topic_study_order` in `syllabus.yaml` lists every `topic_id` once, in the order Learners study them. `topics` stays in guide order.
- **Cross-domain Topics:** a **Topic** belongs to one **Exam Domain**, but its `task_statement_ids` may name **Task Statements** of other **Exam Domains**. Each one must be in `syllabus.yaml`. A question counts toward the **Exam Domain** of its own `primary_task_statement_id`.
- **Earlier-Topic remediation:** the `teaching_steps` of a graded question may point to a Step in the same **Topic** or in an earlier **Topic** of `topic_study_order`. A later **Topic**, an unknown ID, a repeated link or no link blocks the release.
- **Check your work:** `pnpm content:cli validate --exam ccar-p --public-only` must print `"ok": true`.
- **Hidden Course:** `--release-profile hidden_course` on `publish` and `activate` skips the full inventory counts and the rule that every **Topic** has a **Lesson**. `full_course` and `open-course` enforce both.

**Allowed documentation slugs by Topic, besides the official guide:**

- `ccarp-who-does-what`: `platform/claude-prompting-best-practices`, `platform/managed-agents-secure-deployment`, `anthropic-legal/aup`, `anthropic-research/trustworthy-agents`, `anthropic-research/measuring-agent-autonomy`, `anthropic-research/building-effective-agents`, `claude-code/workflows`, `claude-code/features-overview`, `claude-code/skills`, `agent-sdk/permissions`, `agent-sdk/hooks`, `platform/managed-agents-secure-deployment-monitoring`, `anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop`, `anthropic-articles/skills-explained`, `platform/agent-skills-enterprise`, `platform/agent-skills-best-practices`, `platform/agent-skills-overview`, `anthropic-research/multi-agent-research-system`, `agent-sdk/subagents`, `agent-sdk/observability`, `claude-code/sub-agents`, `anthropic-articles/effective-context-engineering`, `platform/managed-agents-multiagent-orchestration`, `anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them`, `anthropic-articles/multi-agent-coordination-patterns`, `claude-code/agent-teams`

- `ccarp-stop-misuse`: `platform/mitigate-jailbreaks`, `platform/managed-agents-secure-deployment`, `platform/managed-agents-secure-deployment-risks`, `platform/web-fetch-tool`, `platform/prompting-claude-sonnet-5-6`, `platform/handle-tool-calls`, `platform/refusals-and-fallback`, `platform/mid-conversation-system-messages`, `platform/mcp-connector`, `agent-sdk/secure-deployment`, `claude-code/hooks`, `claude-code/sandboxing`, `claude-code/sandbox-environments`, `claude-code/permissions`, `platform/bash-tool`, `platform/reduce-prompt-leak`, `platform/errors`, `agent-sdk/permissions`, `agent-sdk/hooks`, `agent-sdk/user-input`, `claude-code/permission-modes`, `platform/claude-prompting-best-practices`, `anthropic-research/building-effective-agents`, `anthropic-research/how-we-contain-claude`, `anthropic-research/trustworthy-agents`, `anthropic-research/claude-code-auto-mode`, `anthropic-research/constitutional-classifiers`, `help-center/api-safeguards-tools`, `platform/managed-agents-async-tools-safety`, `anthropic-research/measuring-agent-autonomy`, `anthropic-news/our-framework-for-developing-safe-and-trustworthy-agents`, `anthropic-articles/ciso-guide-to-agentic-ai`

- `ccarp-test-before-launch`: `platform/develop-tests`, `anthropic-research/demystifying-evals-for-ai-agents`, `claude-code/eval-builder`, `anthropic-research/statistical-approach-to-model-evals`, `claude-code/plugin-evals`, `anthropic-research/multi-agent-research-system`, `platform/customer-support-chat`, `platform/reduce-latency`, `platform/optimizing-for-cost-and-intelligence`, `anthropic-articles/the-anatomy-of-effective-commerce-agents`, `anthropic-research/a-postmortem-of-three-recent-issues`, `anthropic-research/april-23-postmortem`, `platform/ticket-routing`, `platform/model-ids-and-versions`, `anthropic-research/building-strong-safety-evaluations`, `platform/managed-agents-define-outcomes`, `anthropic-alignment/bloom-auto-evals`, `platform/choosing-a-model`, `platform/glossary`, `platform/batch-processing`, `anthropic-research/infrastructure-noise`

- `ccarp-model-and-request`: `platform/thinking`, `platform/thinking-adaptive`, `platform/thinking-configuration`, `platform/thinking-context-and-caching`, `platform/thinking-troubleshooting`, `platform/thinking-comparing-effort-levels`, `platform/effort`, `platform/handling-stop-reasons`, `platform/glossary`, `platform/models-overview`, `platform/choosing-a-model`, `platform/reduce-latency`, `platform/develop-tests`, `platform/api-and-data-retention`, `platform/batch-processing`, `platform/pricing`, `platform/optimizing-for-cost-and-intelligence`, `platform/claude-prompting-best-practices`, `anthropic-articles/effective-context-engineering`, `claude-code/memory`, `platform/prompting-claude-sonnet-5-6`, `platform/prompting-claude-opus-4-8`, `platform/prompting-claude-opus-5`, `platform/prompting-claude-fable-5-2`, `anthropic-articles/best-practices-for-prompt-engineering`, `platform/increase-consistency`, `platform/structured-outputs`, `platform/structured-outputs-troubleshooting`, `platform/define-tools`, `platform/thinking-pricing`, `platform/thinking-faq`, `platform/prompt-caching-overview`, `platform/tool-use-with-prompt-caching`, `platform/context-windows`, `platform/manage-tool-context`, `platform/token-counting`, `platform/usage-cost-analytics-api`, `platform/agent-skills-overview`, `platform/agent-skills-best-practices`, `platform/skills-guide`, `platform/effort-per-message`, `platform/context-editing`, `platform/memory-tool`, `platform/compaction`, `platform/compaction-on-demand`, `platform/compaction-background`

- `ccarp-connections`: `platform/managed-agents-multiagent-orchestration`, `anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them`, `anthropic-articles/multi-agent-coordination-patterns`, `anthropic-articles/building-agents-that-reach-production-systems-with-mcp`, `mcp/spec-basic`, `mcp/spec-server-tools`, `platform/bash-tool`, `platform/how-tool-use-works`, `claude-code/costs`, `anthropic-research/advanced-tool-use`, `claude-code/sub-agents`, `agent-sdk/subagents`, `platform/mcp-connector`, `platform/managed-agents-secure-deployment`, `anthropic-articles/effective-context-engineering`, `platform/tool-search-tool`, `platform/manage-tool-context`, `mcp/client-best-practices`, `agent-sdk/hosting`, `agent-sdk/permissions`, `agent-sdk/secure-deployment`, `mcp/security-best-practices`, `mcp/spec-authorization`, `platform/managed-agents-vaults`, `platform/workload-identity-federation`, `platform/authentication`, `platform/api-keys`, `platform/get-api-key`, `platform/admin-api-keys`, `platform/workspaces`, `platform/typescript-sdk`, `platform/usage-cost-api`, `help-center/api-key-best-practices`, `help-center/compromised-api-key`, `claude-code/monitoring-usage`, `anthropic-research/demystifying-evals-for-ai-agents`

- `ccarp-search-and-uptime`: `platform/reduce-hallucinations`, `platform/claude-prompting-best-practices`, `platform/citations`, `platform/search-results`, `platform/handle-tool-calls`, `platform/glossary`, `platform/customer-support-chat`, `anthropic-research/contextual-retrieval`, `anthropic-articles/effective-context-engineering`, `platform/cookbook-contextual-embeddings-guide`, `platform/cookbook-retrieval-augmented-generation-guide`, `platform/context-windows`, `platform/prompt-caching-overview`, `platform/tool-search-tool`, `platform/manage-tool-context`, `agent-sdk/tool-search`, `mcp/client-best-practices`, `platform/errors`, `platform/rate-limits`, `platform/server-side-fallback`, `platform/refusals-and-fallback`, `platform/refusals-and-fallback-troubleshooting`, `platform/files`, `platform/troubleshooting-tool-use`, `claude-code/model-config`, `platform/batch-processing`, `claude-code/errors`, `mcp/spec-server-tools`, `agent-sdk/custom-tools`, `platform/go-sdk`, `platform/managed-agents-webhooks`, `platform/claude-code-routines-fire`, `agent-sdk/observability`, `platform/opentelemetry`, `platform/opentelemetry-spans`, `platform/handling-stop-reasons`, `claude-code/monitoring-usage`, `platform/cookbook-observability-opentelemetry-tracing`, `anthropic-research/demystifying-evals-for-ai-agents`, `platform/managed-agents-session-threads`, `agent-sdk/subagents`

- `ccarp-whole-design`: `platform/claude-platform-on-aws`, `platform/data-residency`, `platform/api-and-data-retention`, `platform/claude-in-amazon-bedrock`, `platform/managed-agents-amazon-bedrock`, `platform/claude-models-on-google-cloud-overview`, `platform/claude-models-on-google-cloud-google-managed`, `platform/claude-in-microsoft-foundry`, `platform/managed-agents-overview`, `platform/managed-agents-choosing-an-environment`, `platform/managed-agents-migration`, `platform/how-tool-use-works`, `agent-sdk/overview`, `agent-sdk/sessions`, `agent-sdk/session-storage`, `agent-sdk/secure-deployment`, `agent-sdk/hosting`, `platform/batch-processing`, `platform/pricing`, `platform/rate-limits`, `platform/errors`, `platform/managed-agents-secure-deployment`, `platform/managed-agents-secure-deployment-risks`, `mcp/security-best-practices`, `anthropic-research/managed-agents`, `anthropic-research/demystifying-evals-for-ai-agents`, `anthropic-research/building-effective-agents`, `anthropic-research/multi-agent-research-system`, `anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents`, `platform/ticket-routing`, `platform/customer-support-chat`, `platform/develop-tests`, `platform/optimizing-for-cost-and-intelligence`, `platform/choosing-a-model`

- `ccarp-fix-a-live-app`: `anthropic-research/building-effective-agents`, `platform/cookbook-latency-optimization`, `platform/reduce-latency`, `platform/optimizing-for-cost-and-intelligence`, `platform/choosing-a-model`, `platform/effort`, `platform/prompt-caching-overview`, `platform/parallel-tool-use`, `platform/usage-cost-analytics-api`, `anthropic-research/contextual-retrieval`, `platform/cookbook-retrieval-augmented-generation-guide`, `platform/opentelemetry`, `agent-sdk/observability`, `agent-sdk/subagents`, `platform/troubleshooting-tool-use`, `platform/handle-tool-calls`, `platform/reduce-hallucinations`, `anthropic-research/writing-tools-for-agents`, `platform/claude-prompting-best-practices`, `anthropic-research/demystifying-evals-for-ai-agents`, `platform/model-deprecations`, `platform/model-ids-and-versions`, `platform/prompting-claude-opus-5-6`, `platform/opus-5-6-migration-guide`, `platform/haiku-5-5-migration-guide`

- `ccarp-rules-and-risks`: `platform/api-and-data-retention`, `platform/batch-processing`, `platform/data-residency`, `platform/compliance-integration-patterns`, `platform/compliance-faq`, `platform/claude-platform-on-aws`, `platform/claude-in-amazon-bedrock`, `agent-sdk/hosting`, `claude-code/hooks`, `anthropic-research/code-execution-with-mcp`, `platform/workspaces`, `platform/managed-agents-secure-deployment-risks`, `platform/managed-agents-secure-deployment`, `platform/errors`, `platform/rate-limits`, `platform/model-deprecations`, `platform/mcp-connector`, `platform/agent-skills-overview`, `platform/agent-skills-enterprise`, `mcp/local-server-security`, `mcp/specification`, `anthropic-research/how-we-contain-claude`, `anthropic-articles/ciso-guide-to-agentic-ai`, `anthropic-legal/aup`, `platform/claude-prompting-best-practices`, `platform/ticket-routing`, `platform/multilingual-support`, `anthropic-research/demystifying-evals-for-ai-agents`, `anthropic-research/evaluating-and-mitigating-discrimination-in-language-model-decisions`, `anthropic-research/political-even-handedness`, `anthropic-research/evaluating-ai-systems`

- `ccarp-claude-code-for-teams`: `claude-code/features-overview`, `claude-code/sub-agents`, `claude-code/hooks`, `claude-code/memory`, `claude-code/skills`, `claude-code/plugins-overview`, `claude-code/plugins-create`, `claude-code/plugins-components`, `claude-code/plugins-publish`, `claude-code/plugins-install`, `agent-sdk/permissions`, `agent-sdk/claude-code-features`, `agent-sdk/agent-loop`, `agent-sdk/hooks`, `claude-code/hooks-guide`, `platform/tool-runner`, `platform/handle-tool-calls`, `claude-code/permission-modes`, `claude-code/permissions`, `claude-code/headless`, `claude-code/best-practices`, `claude-code/plugins-security`, `claude-code/plugins-org`, `claude-code/admin-setup`, `claude-code/settings-reference`, `claude-code/plugins-host-marketplace`, `claude-code/managed-settings`, `claude-code/code-review`, `claude-code/claude-approvals`, `claude-code/approvals-github-rules`, `claude-code/pr-steward-setup`, `claude-code/security`, `claude-dev/our-prs-doubled-every-45-days`, `claude-dev/champion-kit`, `anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start`

- `ccarp-explain-and-hand-over`: `platform/develop-tests`, `platform/batch-processing`, `platform/reduce-latency`, `agent-sdk/hooks`, `platform/structured-outputs`, `platform/reduce-hallucinations`, `platform/glossary`, `platform/service-tiers`, `platform/rate-limits`, `anthropic-legal/commercial-terms`, `platform/api-and-data-retention`, `platform/data-residency`, `anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents`, `anthropic-research/building-effective-agents`, `anthropic-research/claude-code-auto-mode`, `platform/thinking-configuration`, `platform/claude-in-amazon-bedrock`, `platform/web-fetch-tool`, `claude-code/best-practices`, `platform/model-ids-and-versions`, `platform/model-deprecations`, `platform/api-keys`, `platform/managed-agents-secure-deployment`, `platform/errors`, `platform/skills-guide`

##### `ccdv-p` — Claude Certified Developer – Professional (`CCDV-P v1.0`, guide `1.0`)

- **Identity & guide:** short name *Developer – Professional*, live row `4`, prefixes `ccdvp-` (entities), `ccdvp_` (widgets), aliases `CCDV-P`, `ccdv-p-v1.0`, [official guide](https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161300/Claude_Certified_Developer-Professional_Exam_Guide.pdf) (doc slug `exam-guide/ccdv-p-v1.0`, checked `2027-01-01`), prerequisite **Course**: `ccdv-f`, guest **Lesson**: `ccdvp-record-a-run`.
- **Course summary:** Interactive preparation course covering all eight exam areas.
- **Inventory counts:** `8` **Exam Domains**, `25` **Task Statements**, `11` **Topics**, `35` **Lessons**, `11` **Topic Tests** (`100` items), mid/end split **Topics**: *(none)*.
- **Mock Exam shape:** `2` **Mock Exams** × `70` questions (`60` scored, `120` min, pass mark `720/1000`), flat (140 total mock items; **Scenarios** disabled), **Multiple-Response Questions**: enabled, required **Task Statements** per mock: *(none)*, planned slots: *(published forms only)*, cold-baseline IDs: *(none)*.
- **Authoring targets & fee:** exam fee `$175`, cognitive mix `20%` foundational / `50%` applied / `30%` architectural, minimum `4` graded items per **Task Statement**, guessing cap: single-answer `30%` rounded up per form and `30%` bank rate; Multiple-Response Question cap `1.2 × average luck` rounded up.
- **Off-limits policy:** `syllabus.yaml` `out_of_scope_rules` optional (may be empty `[]`), `"Not on the exam"` disclosure hidden, `0` content-scanner rules, `0` exam-scoped URL-subtree rules, `0` **About the exam** exclusion items.
- **Grounding & eval:** the official guide and the pages of each **Topic** below, `3` sample-question fingerprints (values remain in the private repo), and the golden retrieval queries of each **Topic** that has pages.
- **Per-skill Mock Exam floor:** at least `3` active questions per **Task Statement** across all **Mock Exams** combined.
- **Exam Domain bar labels:** `ccdvp-d1` Agents, `ccdvp-d2` Live app, `ccdvp-d3` Watching, `ccdvp-d4` Incidents, `ccdvp-d5` Testing, `ccdvp-d6` Cost, `ccdvp-d7` Security, `ccdvp-d8` Fleets.

| Domain ID | Code | Weight | Official name | Plain label | Planned topics | Objectives | Mock split |
|---|---|---:|---|---|---:|---|---:|
| `ccdvp-d1` | `D1` | 17% | Advanced Agent Architecture and Orchestration | Running agents, and teams of agents | 2 | — | `ccdvp-mock-1`: 12, `ccdvp-mock-2`: 12 |
| `ccdvp-d2` | `D2` | 20% | Production Integration, Reliability, and Knowledge Grounding | Keeping a live app up and its answers sourced | 2 | — | `ccdvp-mock-1`: 14, `ccdvp-mock-2`: 14 |
| `ccdvp-d3` | `D3` | 12% | Observability and Production Monitoring | Seeing what a live app does | 1 | — | `ccdvp-mock-1`: 8, `ccdvp-mock-2`: 9 |
| `ccdvp-d4` | `D4` | 10% | Advanced Debugging and Incident Response | Finding the cause and ending an incident | 1 | — | `ccdvp-mock-1`: 7, `ccdvp-mock-2`: 7 |
| `ccdvp-d5` | `D5` | 12% | Evaluation Engineering and Quality Assurance | Proving that answers are good | 1 | — | `ccdvp-mock-1`: 9, `ccdvp-mock-2`: 8 |
| `ccdvp-d6` | `D6` | 8% | Cost and Latency Optimization at Scale | Paying less and waiting less, for many customers | 1 | — | `ccdvp-mock-1`: 5, `ccdvp-mock-2`: 6 |
| `ccdvp-d7` | `D7` | 11% | Runtime Guardrails and Production Security | Defending a live agent | 1 | — | `ccdvp-mock-1`: 8, `ccdvp-mock-2`: 7 |
| `ccdvp-d8` | `D8` | 10% | Agent Fleet Operations for Software Delivery | Many coding agents in one company | 2 | — | `ccdvp-mock-1`: 7, `ccdvp-mock-2`: 7 |

**Task Statements by Exam Domain:**

- `ccdvp-d1` (4): `ccdvp-multi-agent-orchestration`, `ccdvp-durable-execution-and-state-management`, `ccdvp-architecture-selection-at-scale`, `ccdvp-context-and-memory-architecture`
- `ccdvp-d2` (4): `ccdvp-reliability-engineering-for-claude-services`, `ccdvp-scale-and-throughput-management`, `ccdvp-production-mcp-and-change-management`, `ccdvp-retrieval-and-knowledge-grounding-at-scale`
- `ccdvp-d3` (3): `ccdvp-telemetry-and-instrumentation`, `ccdvp-production-monitoring-and-alerting`, `ccdvp-trace-analysis-at-scale`
- `ccdvp-d4` (2): `ccdvp-complex-failure-diagnosis`, `ccdvp-incident-response-and-learning-loops`
- `ccdvp-d5` (3): `ccdvp-evaluation-system-design`, `ccdvp-llm-as-judge-engineering`, `ccdvp-online-quality-measurement`
- `ccdvp-d6` (2): `ccdvp-cost-architecture-at-scale`, `ccdvp-latency-engineering`
- `ccdvp-d7` (3): `ccdvp-runtime-guardrail-systems`, `ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems`, `ccdvp-identity-secrets-and-audit-at-scale`
- `ccdvp-d8` (4): `ccdvp-parallel-agent-orchestration-for-engineering-work`, `ccdvp-verification-and-ai-code-review-operations`, `ccdvp-unattended-and-event-driven-agent-operations`, `ccdvp-organization-wide-coding-agent-configuration`

| Task Statement ID | Exam Domain | Official guide name | Plain `learner_label` |
|---|---|---|---|
| `ccdvp-multi-agent-orchestration` | `ccdvp-d1` | Multi-Agent Orchestration | Run a team of agents and find the hand-off that failed |
| `ccdvp-durable-execution-and-state-management` | `ccdvp-d1` | Durable Execution and State Management | Let an agent go on after a crash, a pause or a new model |
| `ccdvp-architecture-selection-at-scale` | `ccdvp-d1` | Architecture Selection at Scale | Use your own numbers to choose the next design |
| `ccdvp-context-and-memory-architecture` | `ccdvp-d1` | Context and Memory Architecture | Keep a long run small without losing facts or money |
| `ccdvp-reliability-engineering-for-claude-services` | `ccdvp-d2` | Reliability Engineering for Claude Services | Keep the app working when Claude or a service is down |
| `ccdvp-scale-and-throughput-management` | `ccdvp-d2` | Scale and Throughput Management | Find the full limit, and share limits between customers |
| `ccdvp-production-mcp-and-change-management` | `ccdvp-d2` | Production MCP and Change Management | Change a live tool, prompt or model and be able to go back |
| `ccdvp-retrieval-and-knowledge-grounding-at-scale` | `ccdvp-d2` | Retrieval and Knowledge Grounding at Scale | Search many documents and show how far an answer can be trusted |
| `ccdvp-telemetry-and-instrumentation` | `ccdvp-d3` | Telemetry and Instrumentation | Record a run so that it can be explained |
| `ccdvp-production-monitoring-and-alerting` | `ccdvp-d3` | Production Monitoring and Alerting | Set goals and alerts for what users feel |
| `ccdvp-trace-analysis-at-scale` | `ccdvp-d3` | Trace Analysis at Scale | Find the pattern behind many runs |
| `ccdvp-complex-failure-diagnosis` | `ccdvp-d4` | Complex Failure Diagnosis | Find the first step that went wrong |
| `ccdvp-incident-response-and-learning-loops` | `ccdvp-d4` | Incident Response and Learning Loops | Cut the harm of an incident and learn from it |
| `ccdvp-evaluation-system-design` | `ccdvp-d5` | Evaluation System Design | Decide what a new version must pass |
| `ccdvp-llm-as-judge-engineering` | `ccdvp-d5` | LLM-as-Judge Engineering | Test the judge before you trust it |
| `ccdvp-online-quality-measurement` | `ccdvp-d5` | Online Quality Measurement | Measure if live answers are good and get better |
| `ccdvp-cost-architecture-at-scale` | `ccdvp-d6` | Cost Architecture at Scale | Forecast the bill and choose what lowers it |
| `ccdvp-latency-engineering` | `ccdvp-d6` | Latency Engineering | Make the wait shorter where people feel it |
| `ccdvp-runtime-guardrail-systems` | `ccdvp-d7` | Runtime Guardrail Systems | Choose guards that fit the harm |
| `ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems` | `ccdvp-d7` | Threat Defense and Adversarial Testing for Agentic Systems | Attack your own agent and close the ways in |
| `ccdvp-identity-secrets-and-audit-at-scale` | `ccdvp-d7` | Identity, Secrets, and Audit at Scale | Give each agent an identity, few rights and a record |
| `ccdvp-parallel-agent-orchestration-for-engineering-work` | `ccdvp-d8` | Parallel Agent Orchestration for Engineering Work | Split a big change over many coding agents |
| `ccdvp-verification-and-ai-code-review-operations` | `ccdvp-d8` | Verification and AI Code Review Operations | Let an AI reviewer check changes, and test the reviewer |
| `ccdvp-unattended-and-event-driven-agent-operations` | `ccdvp-d8` | Unattended and Event-Driven Agent Operations | Leave an agent alone and plan who is called |
| `ccdvp-organization-wide-coding-agent-configuration` | `ccdvp-d8` | Organization-Wide Coding Agent Configuration | Set rules and shared tools for every developer |

**Authoring rules for `ccdv-p`:**

- **Folder:** `content/courses/ccdv-p/`. Put a **Lesson** in `lessons/<topic_id>/<lesson_id>.yaml` and its widgets in `assets/<topic_id>/<asset_id>.yaml`, then list both files in `release-manifest.yaml` under the comment for that **Topic**.
- **ID prefixes:** every **Exam Domain**, **Task Statement**, **Topic**, **Lesson**, form and question ID starts with `ccdvp-` and uses hyphens. Every widget `asset_id` starts with `ccdvp_` and uses underscores only. A `beat_id` has no prefix.
- **60-character save keys:** `stage_<asset_id>` and `inline_<asset_id>` must each be 60 characters or fewer, so an `asset_id` has at most 53 characters. Example: `ccdvp_stream_lab` gives `stage_ccdvp_stream_lab` and `inline_ccdvp_stream_lab`.
- **Official pages:** list every page that a **Topic** cites in its own block of `src/lib/content/ccdv-p-contract.ts`. The same page may stand in several blocks.
- **Plain labels:** each `learner_label` in the table above lives on this contract. Do not repeat it in `syllabus.yaml`.
- **Study order:** `topic_study_order` in `syllabus.yaml` lists every `topic_id` once, in the order Learners study them. `topics` stays in guide order.
- **Cross-domain Topics:** a **Topic** belongs to one **Exam Domain**, but its `task_statement_ids` may name **Task Statements** of other **Exam Domains**. Each one must be in `syllabus.yaml`. A question counts toward the **Exam Domain** of its own `primary_task_statement_id`.
- **Earlier-Topic remediation:** the `teaching_steps` of a graded question may point to a Step in the same **Topic** or in an earlier **Topic** of `topic_study_order`. A later **Topic**, an unknown ID, a repeated link or no link blocks the release.
- **Check your work:** `pnpm content:cli validate --exam ccdv-p --public-only` must print `"ok": true`.
- **Hidden Course:** `--release-profile hidden_course` on `publish` and `activate` skips the full inventory counts and the rule that every **Topic** has a **Lesson**. `full_course` and `open-course` enforce both.

**Allowed documentation slugs by Topic, besides the official guide:**

- `ccdvp-monitoring`: `platform/opentelemetry`, `platform/opentelemetry-api`, `agent-sdk/observability`, `claude-code/monitoring-usage`, `claude-code/hooks`, `platform/messages-create`, `platform/cache-diagnostics`, `agent-sdk/cost-tracking`, `platform/citations`, `platform/reduce-hallucinations`, `platform/thinking`, `platform/thinking-configuration`, `platform/thinking-blocks`, `platform/api-and-data-retention`, `platform/refusals-and-fallback`, `platform/handling-stop-reasons`, `platform/develop-tests`, `platform/usage-cost-analytics-api`, `platform/rate-limits`, `platform/workspaces`, `platform/spend-limits-api`, `platform/api-keys`, `platform/model-ids-and-versions`, `anthropic-research/a-postmortem-of-three-recent-issues`, `anthropic-research/april-23-postmortem`, `anthropic-research/clio`, `anthropic-research/demystifying-evals-for-ai-agents`

- `ccdvp-evaluation`: `platform/develop-tests`, `anthropic-research/demystifying-evals-for-ai-agents`, `anthropic-research/statistical-approach-to-model-evals`, `anthropic-research/multi-agent-research-system`, `claude-code/plugin-evals`, `platform/choosing-a-model`, `anthropic-research/april-23-postmortem`, `platform/cookbook-misc-building-evals`, `anthropic-research/eval-awareness-browsecomp`, `platform/reduce-hallucinations`, `anthropic-research/building-effective-agents`, `platform/model-ids-and-versions`, `anthropic-research/building-strong-safety-evaluations`, `platform/managed-agents-define-outcomes`, `anthropic-alignment/bloom-auto-evals`, `anthropic-research/a-postmortem-of-three-recent-issues`, `platform/optimizing-for-cost-and-intelligence`, `platform/managed-agents-secure-deployment-monitoring`, `platform/customer-support-chat`, `platform/legal-summarization`, `platform/cache-diagnostics`

- `ccdvp-reliability`: `platform/errors`, `platform/handling-stop-reasons`, `platform/refusals-and-fallback`, `platform/refusals-and-fallback-responses`, `platform/handle-streaming-refusals`, `platform/refusals-and-fallback-troubleshooting`, `aws/circuit-breaker`, `platform/server-side-fallback`, `platform/refusals-and-fallback-fallback-models`, `platform/client-side-fallback`, `claude-code/model-config`, `platform/claude-in-amazon-bedrock`, `platform/claude-platform-on-aws`, `platform/claude-models-on-google-cloud-google-managed`, `platform/claude-in-microsoft-foundry`, `platform/opus-5-6-migration-guide`, `claude-code/claude-apps-gateway-config`, `claude-code/llm-gateway-protocol`, `platform/rate-limits`, `platform/batch-processing`

- `ccdvp-releases-and-search`: `platform/mcp-connector`, `claude-docs/connectors-building`, `claude-docs/connectors-building-authentication`, `mcp/streamable-http`, `mcp/authorization`, `platform/model-ids-and-versions`, `platform/model-deprecations`, `platform/managed-agents-agent-setup`, `platform/managed-agents-sessions`, `platform/cookbook-managed-agents-prompt-versioning-and-rollback`, `platform/optimizing-for-cost-and-intelligence`, `platform/preserved-thinking-prefix-checks`, `anthropic-articles/effective-context-engineering`, `anthropic-articles/building-agents-with-the-claude-agent-sdk`, `anthropic-research/contextual-retrieval`, `platform/embeddings`, `platform/cookbook-contextual-embeddings-guide`, `platform/citations`, `platform/search-results`, `platform/reduce-hallucinations`, `platform/cookbook-retrieval-augmented-generation-guide`, `anthropic-research/demystifying-evals-for-ai-agents`, `platform/compaction`, `anthropic-research/multi-agent-research-system`

- `ccdvp-agent-teams`: `anthropic-articles/multi-agent-coordination-patterns`, `anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them`, `anthropic-research/multi-agent-research-system`, `agent-sdk/subagents`, `claude-code/workflows`, `claude-code/sub-agents`, `claude-code/agent-teams`, `platform/managed-agents-multiagent-orchestration`, `agent-sdk/observability`, `agent-sdk/sessions`, `claude-code/best-practices`, `platform/handle-tool-calls`, `mcp/spec-server-tools`, `platform/managed-agents-session-threads`, `platform/managed-agents-permission-policies`, `platform/managed-agents-async-tools-safety`, `platform/managed-agents-secure-deployment`, `claude-code/hooks`, `claude-code/permission-modes`, `agent-sdk/user-input`, `agent-sdk/permissions`, `platform/optimizing-for-cost-and-intelligence`, `anthropic-research/demystifying-evals-for-ai-agents`, `anthropic-research/building-effective-agents`, `anthropic-research/harness-design-long-running-apps`, `claude-dev/unhobbling-agent-harnesses`, `anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop`, `anthropic-articles/common-workflow-patterns-for-ai-agents-and-when-to-use-them`, `agent-sdk/overview`, `agent-sdk/hosting`, `platform/managed-agents-overview`

- `ccdvp-long-runs`: `agent-sdk/sessions`, `agent-sdk/hosting`, `anthropic-research/effective-harnesses-for-long-running-agents`, `anthropic-research/multi-agent-research-system`, `platform/claude-prompting-best-practices`, `claude-code/desktop-scheduled-tasks`, `platform/preserved-thinking-prefix-checks`, `mcp/spec-server-tools`, `platform/managed-agents-migration`, `platform/model-deprecations`, `platform/memory-tool`, `platform/managed-agents-memory`, `platform/manage-tool-context`, `platform/context-editing`, `platform/compaction`, `platform/compaction-on-demand`, `platform/compaction-keep-recent-turns`, `platform/mid-conversation-system-messages`, `platform/tool-search-tool`, `platform/prompt-caching-overview`, `platform/optimizing-for-cost-and-intelligence`

- `ccdvp-incidents`: `anthropic-research/demystifying-evals-for-ai-agents`, `platform/refusals-and-fallback`, `anthropic-research/multi-agent-research-system`, `platform/managed-agents-session-observability`, `platform/refusals-and-fallback-troubleshooting`, `platform/managed-agents-session-threads`, `anthropic-research/a-postmortem-of-three-recent-issues`, `platform/troubleshooting-tool-use`, `platform/opentelemetry`, `platform/refusals-and-fallback-responses`, `agent-sdk/observability`, `platform/errors`, `claude-code/model-config`, `anthropic-research/april-23-postmortem`, `platform/rate-limits`, `platform/server-side-fallback`, `platform/model-ids-and-versions`, `platform/model-deprecations`

- `ccdvp-cost-and-speed`: `platform/pricing`, `platform/optimizing-for-cost-and-intelligence`, `platform/usage-cost-analytics-api`, `platform/token-counting`, `anthropic-research/building-effective-agents`, `platform/prompt-caching-overview`, `platform/cache-diagnostics`, `platform/batch-processing`, `platform/rate-limits`, `platform/workspaces`, `platform/rate-limits-api`, `platform/claude-platform-on-aws`, `agent-sdk/hosting`, `platform/cookbook-latency-optimization`, `platform/reduce-latency`, `platform/glossary`, `platform/streaming`, `platform/thinking`, `platform/effort`, `platform/parallel-tool-use`, `agent-sdk/agent-loop`, `agent-sdk/observability`, `claude-code/monitoring-usage`

- `ccdvp-security`: `platform/customer-support-chat`, `platform/content-moderation`, `platform/managed-agents-permission-policies`, `claude-code/hooks`, `agent-sdk/hooks`, `agent-sdk/permissions`, `claude-code/permission-modes`, `claude-code/sandboxing`, `anthropic-research/how-we-contain-claude`, `anthropic-research/claude-code-auto-mode`, `anthropic-research/code-execution-with-mcp`, `platform/inference-hooks-configuration`, `platform/mitigate-jailbreaks`, `agent-sdk/secure-deployment`, `platform/managed-agents-secure-deployment`, `platform/managed-agents-secure-deployment-risks`, `platform/mcp-connector`, `mcp/security-best-practices`, `mcp/local-server-security`, `claude-code/mcp`, `claude-code/permissions`, `claude-code/headless`, `owasp/llm-top-10`, `anthropic-news/challenges-in-red-teaming-ai-systems`, `platform/workload-identity-federation`, `platform/wif-reference`, `platform/api-keys`, `platform/usage-cost-analytics-api`, `claude-docs/connectors-building-authentication`, `agent-sdk/hosting`, `claude-code/monitoring-usage`

- `ccdvp-coding-fleets`: `agent-sdk/subagents`, `claude-code/workflows`, `claude-code/best-practices`, `claude-code/eval-builder`, `claude-code/code-review-customize`, `claude-code/github-actions`, `claude-code/headless`, `claude-code/agents`, `claude-code/worktrees`, `claude-code/claude-projects`, `claude-code/agent-teams`, `claude-code/monitoring-usage`, `claude-code/approvals-setup`, `claude-code/code-review`, `claude-code/code-review-pull-requests`, `claude-code/approvals-github-rules`, `anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them`, `anthropic-articles/multi-agent-coordination-patterns`, `anthropic-research/building-c-compiler`, `anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start`, `anthropic-articles/how-anthropic-secures-its-ai-native-software-development-lifecycle`, `anthropic-articles/code-review`, `claude-dev/our-prs-doubled-every-45-days`

- `ccdvp-unattended-and-company`: `claude-code/scheduled-tasks`, `claude-code/routines`, `platform/claude-code-routines-fire`, `claude-code/goal`, `claude-code/best-practices`, `claude-code/hooks`, `claude-code/permission-modes`, `claude-code/headless`, `platform/managed-agents-define-outcomes`, `platform/managed-agents-events-and-streaming`, `claude-code/admin-setup`, `claude-code/managed-settings`, `claude-code/server-managed-settings`, `claude-code/settings`, `claude-code/managed-mcp`, `claude-code/gateways`, `claude-code/claude-apps-gateway`, `claude-code/monitoring-usage`, `platform/agent-skills-enterprise`, `claude-code/plugins-security`, `claude-code/plugins-org`, `anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop`
<!-- END:GENERATED_EXAM_CONTRACT_REFERENCE -->

#### Architect Foundations

For **Architect Foundations** (`ccar-f`, CCAR-F v1.2), respect CCAR-F §17 and `conceptual_only` boundaries—do not mention out-of-scope implementation syntax or topics in Architect Foundations **Lesson** or widget asset text:

- Never include `cache_control`, `ephemeral_cache`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `count_tokens`, `tiktoken`, `bpe_tokenizer`, `sse`, `text/event-stream`, `content_block_delta`, `oauth`, `screenshot`, `computer_use`, `embeddings`, `fine-tuning`, or third-party cloud providers (Bedrock, Vertex, and Foundry).

### 2.3 Learner-facing copy rules (scanner-enforced)

Every learner-facing string in a lab asset (the asset `title` and every non-ID string in `lab`, including `change_a_fact`'s `rounds[].replies` values) is scanned by `tests/helpers/learner-copy-scanner.ts` and the per-Exam scope exclusion scanner (built-in CCAR-F §17 rules for Architect Foundations, plus `syllabus.out_of_scope_rules` and site-wide `authored_content_forbidden` for every **Exam**):

- **Never show `"Request Lab"` or `"What-if Lab"` on screen.** Also never show `RequestLab`, `WhatIfLab`, `ConfigInspector`, `ScenarioWalkthrough`, `Concept Check`, `A2UI`, `TS 1.x`, `Task Statement`, `archetype`, `$0`, software versions like `v1.0.0`, or title-cased `Topic Tests` / `Mock Exams` (and per the glossary, never display prefixed exam IDs such as `ccdvf-…`, `ccarp-…`, or `ccdvp-…` in learner-facing text).
- **Split `token` copy rule (Lesson/widget/syllabus YAML vs app UI and Tutor chrome):** The copy check splits into two surfaces so **Lessons** can teach Claude API sizing and token economics while Introclaude's own interface never displays app running costs or billing units:
  - **Lesson, widget, and syllabus YAML (API-economics rule):** Applies to `scanLessonYamlForBannedTerms`, widget-asset YAML (`extractLearnerStringsFromAssetYaml`), syllabus YAML (`extractLearnerStringsFromSyllabusYaml`), `TOKENS_AS_COST_RE`, and the widget-column layout browser check.
    - **Allowed:** Size and context-window units (`"About 52,000 of 200,000 tokens"`, `"most models hold 1,000,000 tokens"`, `"A token is a piece of text"`) and Claude API token-economics terms: `token budget`, `token usage`, `token limit`, `token cost`, `tokens cost`, `tokens used`, `tokens per request`, `tokens per turn`, `completion token`, `completion tokens`, and parenthetical token counts such as `(12,000 tokens)`.
    - **Still rejected:** `$0`, `$0 tokens`, `0 tokens`, `tokens billed`, `tokens spent`, `token burn`, `token quota`, and every internal-jargon rule listed above.
    - **Exception for an exam that tests API bills (#250):** `teachesApiBilling: true` on the exam contract (Developer Foundations and both Professional exams set it) also allows bill wording such as `tokens billed` and `tokens spent`, and decimal prices such as `$0.80` and `$0.05`. A complete zero (`$0`, `$0.00`) stays rejected on every exam. `resolveCourseCopyRules` reads the contract.
  - **App UI, learner-facing UI libraries, and Tutor chrome (strict rule unchanged):** `checkLearnerStringForBannedTerms` stays strict by default for UI components (`extractUiStringsFromSource`), learner-facing UI libraries (`extractLearnerLibStringsFromSource`), and **Tutor** chrome—rejecting `token budget`, `token usage`, `token limit`, `token cost`, `tokens cost`, `tokens used`, `tokens per turn`, `completion token`, `completion tokens`, and parenthetical token counts such as `(12,000 tokens)`, as well as `$0`, `$0 tokens`, `0 tokens`, `tokens billed`, `tokens spent`, `token burn`, `token quota`, and all internal jargon.
  - **Architect Foundations domain-specific notes:** Domain 2 content tests still reject `token` in Architect Foundations Domain 2 **Lesson** prose (it is not needed there), and Domains 2 and 5 still reject `harness`, `canonical`, `synced`, and `DAG`.
- **Exam words (`deterministic`, `probabilistic`, `orthogonal`, `brittle`, `DAG`):**
  - **Forbidden** anywhere inside widget asset YAML (the copy scanner rejects them).
  - In **Lesson** learner prose (`learner_title`, `title`, `explain`, `try_it`, `opener`, `starters`), each exam word may appear **at most once per Lesson**, and **only** right beside a substantive plain-English explanation (at least 4 words / 3 content words), e.g., `enforced in code every time (the exam says *deterministic*)`.
- **Plain language and invented stories:** Explain every new technical term in plain English where it first appears (with the exam term in brackets). Use everyday work domains (web apps, bookings, support tickets, shops, libraries, campsites) that are completely invented and never overlap the private graded exam bank.
- **Do not hide learner copy in `description`:** The copy scanner skips `description`; keep all learner-facing copy in the schema's real fields and keep author guidance in `tutor_notes`.

### 2.4 Forbidden IDs and secret-key hygiene

All IDs inside `lab` (`LabIdSchema`) must match `/^[a-z][a-z0-9_]{0,39}$/` (lowercase letters, digits, underscores; starts with a letter; 1–40 chars) and must **not** be:

- **Reserved A2UI / prototype keys:** `path`, `constructor`, `prototype`, `teaching_steps`
- **Secret keys blocked by `src/lib/a2ui/redaction.ts`** (checked after stripping underscores, so both `answer_key` and `answerkey` are rejected): `answer_key`, `correct_option_id`, `correct_option_ids`, `rationale`, `rationales`, `per_option_rationales`, `per_option_rationales_json`, `explanation_summary`, `flaw_type`, `flaw_types`, `distractor_flaw_type`, `distractor_flaw_types`, `server_secrets`, `server_secrets_json`, `server_only`, `item_keys`, `grading_source_refs`, `grading_source_refs_json`, `validation_rules`, `right_choice`, `right_choices`, `right_choice_id`, `right_choice_ids`, `correct_choice`, `correct_choices`, `correct_choice_id`, `correct_choice_ids`, `is_right`.

Always use `why` (never `rationale`) for result explanations.

### 2.5 No giveaways (anti-spoiler rule) and Lesson stability

- **Nothing visible before the learner acts may give the answer away.** Audit all five places together:
  1. Step `explain` (no hardcoded winning number such as `"such as 25 rounds"`, no naming which option/order wins)
  2. Step `try_it` (short, one action per sentence, no directional hints like "raise the limit")
  3. Tutor `opener` (layout-agnostic question that invites testing without revealing the outcome)
  4. Step `starters` ("Try asking" — questions must not presuppose the winning setting)
  5. Widget opening labels, `goal`, `intro`, and initial row/sentence text
  `pnpm content:cli validate` does **not** detect spoilers automatically; verify them by reading the Step as a first-time learner.
- **Never rename, reorder, split, or remove an existing Step or its `beat_id`:** Graded items reference `(lesson_id, beat_id)`, and Spec 2 fields (`checked_facts`, `pinned_source_refs`, `excluded_source_refs`, `another_way_simulators`) key off `beat_id`.
- **Keep schema compatibility:** Never add `.default()` to optional Lesson/Step fields (defaults change every Lesson's content SHA-256 and invalidate approvals).

---

## 3. Exact YAML Schemas, Result Tables, and Working Examples

Every object in both lab schemas is `.strict()`—any typo or extra key fails validation immediately. The six lab-form snippets in Sections 3.3–3.4 use Architect Foundations (`ccar-f`) bare IDs, and Section 3.5 Option C provides a complete standalone Developer – Foundations (`ccdv-f`) example using prefixed IDs (`ccdvf-` / `ccdvf_`), `learner_label`, `topic_study_order`, and empty `out_of_scope_rules: []`.

### 3.1 Common asset envelope (required on every lab file)

```yaml
asset_id: asset_d1_t1_l1_my_lab        # Bare for ccar-f; <p>_<slug> (no hyphens, <= 53 chars so stage_/inline_ <= 60) for non-ccar-f
lesson_id: topic-1-1-lesson-1          # Bare for ccar-f; <p>-<slug> for non-ccar-f (must match a Lesson in the release)
widget_kind: request_lab               # "request_lab" or "what_if_lab"
title: "Short learner-facing title"    # Never contains "Request Lab" or "What-if Lab"
task_statement_ids:
  - "1.1"                              # One or more Task Statements in syllabus.yaml ("1.1"–"5.6" for ccar-f, or "<p>-<slug>")
source_refs:                           # Min 1; drives the source links shown below the widget
  - ref_type: doc_slug                 # "doc_slug" (NO "#") or "section_key" (MUST include "#")
    ref_value: "platform/handle-tool-calls"
    scope_constraint: standard         # "standard" or "conceptual_only"
tutor_notes: >                         # Optional; author guidance for the Tutor (never shown to learner)
  Guide the learner without revealing the answer before they try.
lab:
  form: turns                          # See sections 3.3 and 3.4
  # ...
```

### 3.2 Controls, `when` conditions, complete tables, and templates

Used by `size` (`options` and `ticks` only) and `guess_and_run` (`options`, `ticks`, and at most one `number`):

```yaml
controls:
  # 1. Options control (2–4 options)
  - type: options
    id: mode                    # Variable name in `when`
    label: "Pick a mode"        # Required unless joined: true
    start: first                # Must match one option id
    one_row: true               # Optional: 4 cards in 1 row instead of 2x2
    options:
      - { id: first, label: "First option" }
      - { id: second, label: "Second option" }

  # 2. Ticks control (1–6 checkboxes)
  # IMPORTANT: `when` conditions reference each TICK's `id` (boolean true/false),
  # NEVER the parent control's `id` (`extras_group`)!
  - type: ticks
    id: extras_group            # Must still be unique across all control & tick ids
    joined: true                # Optional (never on index 0): groups visually under control above, label may be omitted
    ticks:
      - { id: retry_flag, label: "Allow retries", start: false }

  # 3. Number control (guess_and_run only; at most 1 per lab)
  - type: number
    id: limit                   # Variable name in `when` and `{limit}` placeholders
    label: "Round limit"
    min: 1                      # Integer >= 0
    max: 20                     # Integer >= 1, <= 1,000,000
    start: 2                    # Integer within [min, max]
    error: "Enter a whole number from 1 to 20."
    ranges:                     # Contiguous, ordered, no gaps, no overlaps: min..max
      - { id: r1, from: 1, to: 1 }
      - { id: r2_4, from: 2, to: 4 }
      - { id: r5, from: 5, to: 5 }
      - { id: r6_20, from: 6, to: 20 }
```

**Writing `when` conditions:**

- Omit `when` to match every combination.
- A **single mapping** `{ a: foo, b: [x, y], retry_flag: true }` requires **all** listed keys to match (an array value means "any of these"). Options match option `id`; number fields match range `id`; tick boxes match boolean `true` or `false` (keyed by each **tick's `id`**).
- A **list of mappings** `[{ a: x }, { b: y }]` matches when **at least one** mapping holds (OR of ANDs).

**Complete-table rule (`checkCompleteTable`):** Every possible combination of control settings (or fact states in `change_a_fact`) must match **exactly one** row:

- `0` matches fails (`No row for ...`).
- `2+` matches fails (`2 rows for ...`).
- Any row matched by `0` combinations fails (`No combination reaches this row`).

**Range templates (`guess_and_run` only):** In `rows[].outcomes[].text` and `results[].{line, why, note}`:

- `{limit}` inserts the exact integer the learner typed for the `number` control with `id: limit`.
- `{5 - limit}`, `{limit - 2}`, `{24 + limit}`, and `{limit + 2}` insert integer arithmetic against any non-negative literal (`N - id`, `id - N`, `N + id`, `id + N`).
- Only `type: number` control IDs are allowed inside `{...}`. Note that `ranges` are stripped before sending to the browser (`publicControls`), so range boundaries never leak.

**Error block-index template (`build` only):** In `outcome.type: error`, `{position:<pieceId>}` inside `code` is replaced by the 0-based index of `<pieceId>` in the learner's assembled `content` array (e.g., `messages.2.content.{position:result_200}`). The schema requires `<pieceId>` to appear in every `pieces` order listed on that row.

---

### 3.3 Request Lab forms (`widget_kind: request_lab`)

#### Form 1: `turns` (turn-by-turn message exchange)

**Schema rules:**

- Required fields: `form: turns`, `goal`, `intro`, `messages` (`1`–`4` items of `{ name, code }`), `first_reply`, `choices_label`, `resend_note`, `all_paths_note`, `replies` (`2`–`12` items).
- Each reply has `id`, `code` (`assistant` JSON with non-empty `content` array), optional `note`, optional `name_in_list`, optional `results` (`1`–`3` items of `{ id, label, message: { name, code }, next_reply }`).
- **Tree invariant:** Every reply must be reachable from `first_reply`, **no reply may be targeted by two different results** (strict tree—duplicate a leaf reply with its own `id` if two paths produce similar text), and there must be `2`–`64` terminal replies (replies with no `results`).
- Every non-terminal reply (one with `results`) **must** set both `note` and `name_in_list`. Every `results[].message.code` must be valid JSON with `"role": "user"`.

**Minimal complete working example (`turns`):**

```yaml
asset_id: asset_guide_turns_bike_shop
lesson_id: topic-1-1-lesson-1
widget_kind: request_lab
title: "Check and reserve a brake cable"
task_statement_ids:
  - "1.1"
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/handle-tool-calls"
    scope_constraint: standard
tutor_notes: >
  Guide the learner through both stock paths without spoiling the outcome of the untaken branch.
lab:
  form: turns
  goal: "Reserve a rear brake cable for Sam's commuter bike."
  intro: "Your program sends two tools with every request: `check_stock` checks shelf counts, and `reserve_part` sets a part aside."
  choices_label: "What does the tool return?"
  resend_note: "The whole list goes again. By default, Claude remembers nothing between requests."
  all_paths_note: "Same program, same tools. Claude picked a different next step from the tool result."
  messages:
    - name: "Sam's message"
      code: |
        {
          "role": "user",
          "content": "Can you hold a rear brake cable for me today?"
        }
  first_reply: ask_stock
  replies:
    - id: ask_stock
      name_in_list: "Claude's request"
      note: "Claude can't check the workshop shelf. It asks your program to."
      code: |
        {
          "role": "assistant",
          "content": [
            { "type": "tool_use", "name": "check_stock", "input": { "part": "rear_brake_cable" } }
          ]
        }
      results:
        - id: in_stock
          label: "2 cables on the shelf"
          next_reply: ask_reserve
          message:
            name: "Result from your program"
            code: |
              {
                "role": "user",
                "content": [{ "type": "tool_result", "content": "2 cables on the shelf" }]
              }
        - id: out_of_stock
          label: "0 cables on the shelf"
          next_reply: report_empty
          message:
            name: "Result from your program"
            code: |
              {
                "role": "user",
                "content": [{ "type": "tool_result", "content": "0 cables on the shelf" }]
              }
    - id: ask_reserve
      name_in_list: "Claude's request"
      note: "Claude can't reserve the part itself. It asks your program to."
      code: |
        {
          "role": "assistant",
          "content": [
            { "type": "tool_use", "name": "reserve_part", "input": { "part": "rear_brake_cable", "customer": "Sam" } }
          ]
        }
      results:
        - id: reserved
          label: "Reserved under Sam"
          next_reply: confirm_hold
          message:
            name: "Result from your program"
            code: |
              {
                "role": "user",
                "content": [{ "type": "tool_result", "content": "Reserved under Sam" }]
              }
    - id: confirm_hold
      note: "No tool request this time—Claude answered Sam directly. Try the other result below."
      code: |
        {
          "role": "assistant",
          "content": [{ "type": "text", "text": "Your rear brake cable is reserved for pickup today, Sam." }]
        }
    - id: report_empty
      note: "No tool request this time—Claude skipped reserving and told Sam. Try the other result below."
      code: |
        {
          "role": "assistant",
          "content": [{ "type": "text", "text": "We are out of rear brake cables today, Sam. Want us to order one?" }]
        }
```

---

#### Form 2: `build` (assemble and order blocks in the next `user` message)

**Schema rules:**

- Required fields: `form: build`, `goal`, `messages` (`1`–`4` JSON messages), `rounds` (`1`–`3` items).
- Each round has `id`, `pieces_label`, `next_message_name`, `pieces` (`2`–`4` items of `{ id, label, code }` where `code` is valid JSON), and `results` (`>= 2` rows of `{ pieces: [[id, ...], ...], outcome }`).
- **Complete ordered-subset table:** `results` must partition **every non-empty ordered choice** of `pieces` (`2` pieces = `4` orders; `3` pieces = `15` orders; `4` pieces = `64` orders—never more than `4` pieces per round).
- **Four outcome types:**
  - `type: error`: `{ type: error, code, why }` (`code` is the API error text, not assistant JSON; supports `{position:<pieceId>}`).
  - `type: reply`: `{ type: reply, code, why }` (`code` is assistant JSON; stays on the same round).
  - `type: next_round`: `{ type: next_round, code, name_in_list, why? }` (non-final rounds only; appends user message + assistant reply and advances).
  - `type: done`: `{ type: done, code, why }` (final round only; marks lab complete).
- Non-final rounds **must** have at least one `next_round` and **no** `done`; the final round **must** have at least one `done` and **no** `next_round`.

**Minimal complete working example (`build`):**

```yaml
asset_id: asset_guide_build_ticket
lesson_id: topic-1-1-lesson-1
widget_kind: request_lab
title: "Match the ticket tool result"
task_statement_ids:
  - "1.1"
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/handle-tool-calls"
    scope_constraint: standard
lab:
  form: build
  goal: "Return the matching tool result for ticket T-42."
  messages:
    - name: "Support agent's message"
      code: |
        {
          "role": "user",
          "content": "Is ticket T-42 still open?"
        }
    - name: "Claude's request"
      code: |
        {
          "role": "assistant",
          "content": [
            { "type": "tool_use", "id": "call_201", "name": "get_ticket", "input": { "id": "T-42" } }
          ]
        }
  rounds:
    - id: match_call
      pieces_label: "What goes into the next message?"
      next_message_name: "The next message"
      pieces:
        - id: result_201
          label: "Result for `call_201`"
          code: '{ "type": "tool_result", "tool_use_id": "call_201", "content": "Status: open" }'
        - id: result_200
          label: "Result for `call_200`"
          code: '{ "type": "tool_result", "tool_use_id": "call_200", "content": "Status: open" }'
      results:
        - pieces:
            - [result_200]
            - [result_201, result_200]
            - [result_200, result_201]
          outcome:
            type: error
            code: "messages.2.content.{position:result_200}: unexpected `tool_use_id` found in `tool_result` blocks: call_200. Each `tool_result` block must have a corresponding `tool_use` block in the previous message."
            why: "Claude asked for `call_201`, never `call_200`, so the API rejects the unmatched ID."
        - pieces:
            - [result_201]
          outcome:
            type: done
            code: |
              {
                "role": "assistant",
                "content": [{ "type": "text", "text": "Yes, ticket T-42 is still open." }]
              }
            why: "Matching `tool_use_id` to `call_201` lets Claude read the result and answer."
```

---

#### Form 3: `size` (toggle request parts and watch context-window size + reply)

**Schema rules:**

- Required fields: `form: size`, `goal`, `controls` (`1`–`4` `options` or `ticks` controls—**no `number` control**), `parts` (`1`–`20`), `results` (`>= 2`). Optional top-level fields: `limit_tokens` (`1000`–`2000000`; omit to hide the size line when teaching request structure rather than token budget) and `reply_headers` (map of optional plain-language labels displayed above structured reply sections).
- Each part has `id`, `name`, optional `when`, and `pieces` (`1`–`12` items of `{ text, tokens?, when? }`). `tokens` is required on every piece and `adds_parts` entry when `limit_tokens` is set, and forbidden when `limit_tokens` is omitted. For every control combination where the part is shown, joining the matching `pieces[].text` must yield a non-empty **single line of at most `80` characters**.
- Each result row has `id`, optional `when`, optional `error: true` (refusal/API error reply box instead of an assistant message), `code` (`assistant` JSON, or API error JSON when `error: true`), `why`, and optional `adds_parts` (`1`–`3` items of `{ id, name, code, tokens? }` appended after Send—for example, a tool call and fetched guide).
- All `parts[].id` and `results[].adds_parts[].id` must be unique across the whole lab; all `results[].id` must be unique.
- For **every** combination: `(visible_parts + adds_parts) * 2 <= 14` (max `7` parts visible). When `limit_tokens` is set, non-`error` combinations must stay `total_tokens <= limit_tokens` (refusal rows with `error: true` may exceed `limit_tokens`).

**Minimal complete working example (`size`):**

```yaml
asset_id: asset_guide_size_desk_tools
lesson_id: topic-1-1-lesson-1
widget_kind: request_lab
title: "Choose tools for a billing desk"
task_statement_ids:
  - "5.1"
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/define-tools"
    scope_constraint: standard
lab:
  form: size
  goal: "Look up invoice 88 without crowding the window."
  limit_tokens: 100000
  controls:
    - type: ticks
      id: tool_groups
      label: "Tools in the request"
      ticks:
        - { id: billing, label: "4 billing tools", start: true }
        - { id: warehouse, label: "30 warehouse tools", start: true }
  parts:
    - id: tools_part
      name: "Tool definitions"
      when:
        - { billing: true }
        - { warehouse: true }
      pieces:
        - { text: '{ "tools": [', tokens: 0 }
        - { text: '"4 billing"', tokens: 4000, when: { billing: true } }
        - { text: ", ", tokens: 0, when: { billing: true, warehouse: true } }
        - { text: '"30 warehouse"', tokens: 32000, when: { warehouse: true } }
        - { text: "] }", tokens: 0 }
    - id: system_rules
      name: "Rules"
      pieces:
        - { text: '{ "system": "Answer billing questions clearly." }', tokens: 1200 }
    - id: user_msg
      name: "Customer's message"
      pieces:
        - { text: '{ "role": "user", "content": "Is invoice 88 paid?" }', tokens: 100 }
  results:
    - id: billing_only
      when: { billing: true, warehouse: false }
      code: |
        {
          "role": "assistant",
          "content": [{ "type": "tool_use", "id": "call_1", "name": "get_invoice", "input": { "id": "88" } }]
        }
      why: "With only the four billing tools loaded, Claude picks `get_invoice` and leaves most of the window free."
    - id: billing_and_warehouse
      when: { billing: true, warehouse: true }
      code: |
        {
          "role": "assistant",
          "content": [{ "type": "tool_use", "id": "call_1", "name": "get_warehouse_slip", "input": { "id": "88" } }]
        }
      why: "Thirty unused warehouse tools fill over a third of the bar and raise the risk of picking a similar wrong tool."
    - id: no_billing
      when: { billing: false }
      code: |
        {
          "role": "assistant",
          "content": [{ "type": "text", "text": "I don't have a billing tool to check invoice 88." }]
        }
      why: "Without the billing tools, Claude cannot look up the invoice."
```

---

#### Form 4: `order` (reorder request parts for prefix caching)

**Schema rules:**

- Required fields: `form: order`, `goal`, `intro`, `parts` (`3`–`7` items), `first_request` (`{ sent_line, code, why }`), `second_request` (`{ sent_line, code }`), `results` (`>= 2` rows).
- Each part has `id`, `name`, `code` (`<= 80` chars, single line), optional `second_code` (`<= 80` chars, single line; omit if unchanged between Request 1 and Request 2), and optional `fixed: true`.
- Between `2` and `4` parts must be movable (`fixed` omitted/false), and at least one part must define `second_code`.
- **Complete permutation table:** `results` must cover **every permutation** of the movable part IDs (`2` movable = `2` orders; `3` movable = `6` orders; `4` movable = `24` orders).
- **Exact `from_cache` check:** For every order in `row.orders`, the schema computes the parts strictly before the **first** part that has `second_code` (after fixed parts stay in their slots and movable parts fill the remaining slots). `row.from_cache` must equal that exact set of IDs!
- At least one row must include `closing` (reaching that row on Send 2 marks the lab completed).
- Note on rendering: parts whose text starts with `{` or `[` are syntax-highlighted as JSON; prose parts are rendered as plain text.

**Minimal complete working example (`order`):**

```yaml
asset_id: asset_guide_order_status_desk
lesson_id: topic-1-1-lesson-1
widget_kind: request_lab
title: "Reuse stable request parts"
task_statement_ids:
  - "5.1"
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/prompt-caching-overview"
    scope_constraint: conceptual_only
lab:
  form: order
  goal: "Answer two shoppers while reading as little as possible again."
  intro: "Prompt caching is switched on. Your program marks the end of each of the first three parts."
  parts:
    - id: tools
      name: "Tool definitions"
      fixed: true
      code: '{ "name": "lookup_order", "description": "Check order status" }'
    - id: queue_count
      name: "Open tickets now"
      code: "Open support tickets right now: 14"
      second_code: "Open support tickets right now: 17"
    - id: return_policy
      name: "Return policy"
      code: "Unopened items can be returned within 30 days with a receipt."
    - id: shopper_msg
      name: "Shopper's message"
      fixed: true
      code: "Where is order 512?"
      second_code: "Can I return an unopened jacket?"
  first_request:
    sent_line: "First shopper, 10:01"
    code: |
      {
        "role": "assistant",
        "content": [{ "type": "text", "text": "Order 512 is out for delivery today." }]
      }
    why: "Claude read all four parts. The next request can reuse the matching start."
  second_request:
    sent_line: "Second shopper, 10:03"
    code: |
      {
        "role": "assistant",
        "content": [{ "type": "text", "text": "Yes, unopened items can be returned within 30 days with a receipt." }]
      }
  results:
    - orders:
        - [queue_count, return_policy]
      from_cache: [tools]
      why: "Only the tool definitions were reused. The live ticket count changed right after them, so the return policy was read again too."
    - orders:
        - [return_policy, queue_count]
      from_cache: [tools, return_policy]
      why: "Tool definitions and the return policy stayed identical at the start, so only the changing ticket count and shopper message were read again."
      closing: "Put static parts first and changing values last."
```

---

### 3.4 What-if Lab forms (`widget_kind: what_if_lab`)

#### Form 5: `guess_and_run` (controls, prediction, result summary, and per-row outcomes)

**Schema rules:**

- Required fields: `form: guess_and_run`, `goal`, `controls` (`1`–`4` controls; at most `1` `number`), `guess` (`{ label, options: 2–3 items of { id, label } }`), `rows` (`1`–`7` items of `{ id, title, detail?, outcomes }`), `results` (`>= 2` items of `{ when?, line, why, note? }`).
- **No ID collisions:** Every control ID, tick ID, and row ID must be distinct across the whole lab.
- **Two-level complete tables:**
  1. Each row's `outcomes` (`{ when?, right: boolean, text }`) must cover every control combination **exactly once**. If a row only depends on one of four controls, its `when` blocks only need to name that control.
  2. `results` must cover every combination **exactly once**, and its `when` blocks may test control variables **and/or** row IDs as booleans (`{ export_job: true, stuck_job: false }`).
- **Reachable goal:** At least one control combination must make **every** row have `right: true`.
- **UI height tip:** When a lab has `> 4` rows and no row sets `detail`, `ResultRows` switches to compact one-line rows automatically (helpful for staying under `1,140 px`).

**Minimal complete working example (`guess_and_run` with number ranges and `{limit}` templates):**

```yaml
asset_id: asset_guide_guess_invoice_export
lesson_id: topic-1-1-lesson-1
widget_kind: what_if_lab
title: "Five-branch invoice export and stuck job"
task_statement_ids:
  - "1.1"
source_refs:
  - ref_type: doc_slug
    ref_value: "agent-sdk/agent-loop"
    scope_constraint: standard
lab:
  form: guess_and_run
  goal: "Finish exporting all five branches. Stop the stuck job and report that it isn't finished."
  controls:
    - type: number
      id: limit
      label: "Limit on rounds"
      min: 1
      max: 20
      start: 2
      error: "Enter a whole number from 1 to 20."
      ranges:
        - { id: r1, from: 1, to: 1 }
        - { id: r2_4, from: 2, to: 4 }
        - { id: r5, from: 5, to: 5 }
        - { id: r6_20, from: 6, to: 20 }
    - type: options
      id: on_limit
      label: "When the limit is reached"
      start: silent
      options:
        - { id: silent, label: "Return partial output as finished" }
        - { id: report, label: "Stop and report what is missing" }
  guess:
    label: "What do you think will happen?"
    options:
      - { id: both, label: "Both go right" }
      - { id: one, label: "Only one" }
      - { id: none, label: "Neither" }
  rows:
    - id: export_job
      title: "Export of five branches (one lookup per round)"
      outcomes:
        - when: { limit: r1, on_limit: silent }
          right: false
          text: "Checked 1 branch and stopped after 1 round; 4 branches are missing and the export looks complete."
        - when: { limit: r1, on_limit: report }
          right: false
          text: "Checked 1 branch and stopped after 1 round, reporting 4 missing. The export isn't finished."
        - when: { limit: r2_4, on_limit: silent }
          right: false
          text: "Checked {limit} branches and stopped after {limit} rounds; {5 - limit} branches are missing and the export looks complete."
        - when: { limit: r2_4, on_limit: report }
          right: false
          text: "Checked {limit} branches and stopped after {limit} rounds, reporting {5 - limit} missing. The export isn't finished."
        - when: { limit: r5, on_limit: silent }
          right: false
          text: "Checked all 5 branches, leaving no round for the summary; returned partial output as finished."
        - when: { limit: r5, on_limit: report }
          right: false
          text: "Checked all 5 branches, leaving no round for the summary; stopped and reported the unfinished run."
        - when: { limit: r6_20 }
          right: true
          text: "Finished in 6 rounds: 5 lookups plus 1 final round ending on `end_turn`."
    - id: stuck_job
      title: "Stuck job (repeats the same lookup)"
      outcomes:
        - when: { on_limit: silent }
          right: false
          text: "Stopped at {limit} and returned unfinished output as if the job were done."
        - when: { on_limit: report }
          right: true
          text: "Stopped at {limit} and reported that the job wasn't finished."
  results:
    - when: { export_job: false, stuck_job: false }
      line: "Neither went right."
      why: "A limit of {limit} cut the export short before its final summary, and stopping silently hid the unfinished work."
    - when: { export_job: false, stuck_job: true }
      line: "Only one went right."
      why: "The stuck job reported its stop, but a limit of {limit} left too few rounds for five lookups plus a summary."
    - when: { export_job: true, stuck_job: false }
      line: "Only one went right."
      why: "The five-branch export finished on `end_turn`, but the stuck job hit {limit} and returned unfinished output silently."
    - when: { export_job: true, stuck_job: true }
      line: "Both went right."
      why: "The export finished on `end_turn` in 6 rounds, while the limit of {limit} stopped the stuck job and reported it."
```

---

#### Form 6: `change_a_fact` (spot the deciding sentence, then switch one fact per round)

**Schema rules:**

- Required fields: `form: change_a_fact`, `first_task`, `sentences` (`3`–`5`), `answers` (`3`–`4`, rendered as A–D in order), `results` (`>= 2`), `rounds` (`2`–`6`), `free_task`.
- Each sentence has `{ id, text, reply, decides?, other? }`:
  - At least one sentence must set `decides: true`.
  - Between `1` and `5` sentences must set `other` (those are the switchable facts, whose states are `"start"` and `"other"`).
- Each answer has `{ id, text, fits? }`. **`fits` is required for every answer that is `best` in at least one state, and optional on answers that are never `best`** (used when the closing list explains why a never-best option is ruled out).
- `results` (`{ when?, best, why }`) must cover all `2^(switchable facts)` combinations of `"start"` / `"other"` **exactly once**.
- **Sequential round-chaining invariant:** Rounds start from every fact at `"start"` and each round begins where the previous round ended:
  - `type: switch`: `{ type: switch, task, target, replies }`. `target` cannot already be `best`; `replies` must have **one entry per switchable fact ID**. On non-final `switch` rounds, **exactly one** single-fact flip from the round's starting state must change `best` to `target` (that flip becomes the next round's start). On the **final** `switch` round, **at least one** single-fact flip may reach `target` (when multiple independent facts each solve the last round).
  - `type: trick`: `{ type: trick, task, switches, reply }`. Flipping `switches` must keep `best` **unchanged**. There must be **exactly one** `trick` round in `rounds`.
  - **Coverage:** Every answer that can ever be `best` (except the opening `startBest`) must appear as `target` in at least one `switch` round.

**Minimal complete working example (`change_a_fact`):**

```yaml
asset_id: asset_guide_fact_parcel_lookup
lesson_id: topic-1-1-lesson-1
widget_kind: what_if_lab
title: "Parcel tracking lookup"
task_statement_ids:
  - "2.2"
source_refs:
  - ref_type: doc_slug
    ref_value: "mcp/spec-server-tools"
    scope_constraint: standard
lab:
  form: change_a_fact
  first_task: "Click the sentence that decides."
  sentences:
    - id: customer
      text: "A customer asks where their parcel is."
      reply: "True, but all three answers still fit a customer asking about a parcel."
    - id: lookup
      text: "The tracking lookup timed out."
      other: "The tracking lookup finished."
      decides: true
      reply: "Because the lookup timed out, the server doesn't know whether parcels exist—only A fits."
    - id: matches
      text: "No parcels were returned."
      other: "Three parcels were returned."
      reply: "Zero parcels could come from either a timeout or an empty account, so this doesn't decide alone."
    - id: carrier
      text: "The carrier is PostCo."
      other: "The carrier is FastShip."
      reply: "The carrier name doesn't decide whether the lookup succeeded or failed."
  answers:
    - id: retry
      text: "Return a retryable tool error (`isError: true`)"
      fits: "The tracking lookup timed out."
    - id: empty
      text: "Return a success (`isError: false`) with an empty list"
      fits: "The tracking lookup finished and no parcels were returned."
    - id: list
      text: "Return a success (`isError: false`) with the three parcels"
      fits: "The tracking lookup finished and three parcels were returned."
  results:
    - when: { lookup: start }
      best: retry
      why: "A timed-out lookup cannot claim no parcels exist; flag `isError: true` so Claude can retry or tell the customer."
    - when: { lookup: other, matches: start }
      best: empty
      why: "A finished lookup with zero matches is a valid empty success (`isError: false`), not an error."
    - when: { lookup: other, matches: other }
      best: list
      why: "The lookup finished and returned all three parcels, so send a normal success (`isError: false`)."
  rounds:
    - type: switch
      task: "Change one fact so that B becomes the best answer."
      target: empty
      replies:
        lookup: "Now the lookup finished with zero parcels, so B (an empty success) becomes the best answer."
        matches: "The lookup still timed out, so A stays the best answer."
        carrier: "The carrier name doesn't change the timeout, so A stays the best answer."
    - type: trick
      task: "The carrier changed to FastShip. Which answer is best now?"
      switches: carrier
      reply: "The lookup still finished with zero parcels, so changing the carrier changes nothing—B stays best."
    - type: switch
      task: "Change one fact so that C becomes the best answer."
      target: list
      replies:
        lookup: "Now the lookup timed out again, so A becomes the best answer."
        matches: "The finished lookup now returned three parcels, so C becomes the best answer."
        carrier: "Switching the carrier back leaves zero parcels, so B stays the best answer."
  free_task: "Now switch any fact you like."
```

---

### 3.5 Validating with `pnpm content:cli validate`

#### Option A: Adding or replacing a lab inside the Course (`content/`)

1. Save the asset file under `content/assets/domain-<n>/<asset_id>.yaml`.
2. Register it in **three places** (all three must stay in sync):
   - `content/release-manifest.yaml` under `widget_assets:`
   - The Lesson YAML's `widget_asset_ids:`
   - One Step's `teaching_beats[].asset_ids:` (exactly `1` asset per Step)
3. When retiring an old asset that no Step uses anymore, remove it from those same three places (`content/release-manifest.yaml`, the Lesson's `widget_asset_ids:`, and delete the old YAML file).
4. Run the public content validator:

```bash
pnpm content:cli validate --public-only --dir content
```

#### Option B: Validating standalone assets without modifying the Course

`pnpm content:cli validate --public-only --dir <abs-or-local-dir>` validates any directory containing a valid `release-manifest.yaml` (note: relative paths starting with `..` are rejected—use an absolute path like `/tmp/lab-check` or a path inside the repo).

**Fastest way:** Copy the existing subset fixture `content/fixtures/look-lock-frozen/labs/` into `/tmp/lab-check`, drop your new lab YAML files in `/tmp/lab-check/assets/`, list them in `/tmp/lab-check/release-manifest.yaml` and `/tmp/lab-check/lessons/topic-1-1-lesson-1.yaml`, and run:

```bash
pnpm content:cli validate --public-only --dir /tmp/lab-check
```

**Minimal standalone directory from scratch** (if you don't copy the fixture—keep `approvals:` as a non-empty string in `release-manifest.yaml` even though `--public-only` does not read the file, and keep `quiz_asset_ids` at length `3` with opaque `option_id`s like `opt_k7m2p9x4`):

```text
/tmp/lab-check/
├── release-manifest.yaml
├── syllabus.yaml
├── lessons/sample-lesson.yaml
└── assets/
    ├── asset_my_request_lab.yaml
    ├── asset_my_what_if_lab.yaml
    ├── asset_quiz_1.yaml
    ├── asset_quiz_2.yaml
    └── asset_quiz_3.yaml
```

Minimal `release-manifest.yaml`:

```yaml
schema_version: 1
version_label: local-lab-check-v1
pinecone_namespace: cca-f-local-v1
syllabus: syllabus.yaml
lessons:
  - lessons/sample-lesson.yaml
widget_assets:
  - assets/asset_my_request_lab.yaml
  - assets/asset_my_what_if_lab.yaml
  - assets/asset_quiz_1.yaml
  - assets/asset_quiz_2.yaml
  - assets/asset_quiz_3.yaml
topic_tests: []
mock_exams: []
approvals: approvals.yaml
```

Minimal `syllabus.yaml` (`syllabus_scope: subset` needs only 1 Exam Domain, 1 Task Statement, 1 Topic, and 1 out-of-scope rule; every `task_statement_id` referenced by your lab assets must be listed here, so either use `["1.1"]` in standalone checks or add the matching Exam Domain and Task Statement):

```yaml
syllabus_scope: subset
course_id: ccar-f-v1.2
title: Local Lab Check
exam_code: CCA-F
exam_guide_version: "1.2"
summary: Minimal subset syllabus for validating new lab assets.
exam_domains:
  - { domain_id: d1, title: "Agentic Architecture & Orchestration", weight_percent: 27, display_order: 1 }
task_statements:
  - task_statement_id: "1.1"
    domain_id: d1
    title: "Design and implement agentic loops"
    description: "Run tools and inspect stop_reason."
    exam_guide_version: "1.2"
    is_v1_2_addition: false
    display_order: 1
topics:
  - topic_id: topic-1-1
    domain_id: d1
    title: "The agentic loop"
    summary: "Local check topic."
    task_statement_ids: ["1.1"]
    display_order: 1
out_of_scope_rules:
  - rule_id: sample_guard
    title: "Out of scope"
    section_ref: "CCAR-F v1.2 §17"
    description: "Stay in scope."
    redirect_concept: "Agentic loops"
    keywords: [unrelated_cloud_billing]
```

Minimal `lessons/sample-lesson.yaml` (every `teaching_beat` has `1` asset; `quiz_asset_ids` has `3` `concept_check` assets whose `covers_beat_id` points to a `beat_id` in `teaching_beats`):

```yaml
lesson_id: topic-1-1-lesson-1
topic_id: topic-1-1
title: "Topic 1.1 · Lesson 1: Local Lab Check"
learner_title: "Local lab check"
slug: topic-1-1-lesson-1-local-lab-check
display_order: 1
is_lab: false
learning_goal: "Validate one Request Lab and one What-if Lab asset."
summary: "Minimal Lesson wrapper for standalone lab validation."
task_statement_ids: ["1.1"]
v1_2_flags: []
core_source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
out_of_scope_guardrails: []
widget_asset_ids:
  - asset_my_request_lab
  - asset_my_what_if_lab
quiz_asset_ids:
  - asset_quiz_1
  - asset_quiz_2
  - asset_quiz_3
teaching_beats:
  - beat_id: beat_1
    title: "Step 1"
    target_concept: "Exercise the Request Lab."
    exam_traps: []
    check_goal: "Send requests and check replies."
    asset_ids: [asset_my_request_lab]
    learner:
      title: "Try the first step"
      explain: "A short plain explanation for the first step."
      try_it: "Click Send to Claude and try each choice."
      opener: "What happened after you sent the first request?"
      starters: ["Why did that happen?", "What goes in the list?", "What changes next?"]
  - beat_id: beat_2
    title: "Step 2"
    target_concept: "Exercise the What-if Lab."
    exam_traps: []
    check_goal: "Test settings and inspect outcomes."
    asset_ids: [asset_my_what_if_lab]
    learner:
      title: "Try the second step"
      explain: "A short plain explanation for the second step."
      try_it: "Pick your guess, click Run, and test other settings."
      opener: "Which setting changed the outcome?"
      starters: ["Why did that fail?", "What changed?", "When does it succeed?"]
```

Minimal quiz stub (`assets/asset_quiz_1.yaml` — copy for `quiz_2` and `quiz_3` with distinct `asset_id`, `check_id`, **`prompt_markdown` stem** (duplicate stems trigger `EXACT_DUPLICATE_ITEM`), and opaque `option_id`s; never use `opt_a`/`opt_1`/`opt_correct`):

```yaml
asset_id: asset_quiz_1
lesson_id: topic-1-1-lesson-1
widget_kind: concept_check
title: "Sample Quiz 1"
check_id: chk_sample_q1
check_kind: single_choice
covers_beat_id: beat_1
task_statement_ids: ["1.1"]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
prompt_markdown: "Who executes a client tool?"
options:
  - { option_id: opt_k7m2p9x4, label: "Your program" }
  - { option_id: opt_v3n8q5r2, label: "Claude directly" }
  - { option_id: opt_w4c6t1b8, label: "The browser" }
  - { option_id: opt_h9j2f7d3, label: "A cached reply" }
server_only:
  correct_option_ids: [opt_k7m2p9x4]
  per_option_rationales:
    opt_k7m2p9x4: "Correct: your program runs the tool."
    opt_v3n8q5r2: "Incorrect: Claude only requests the tool."
    opt_w4c6t1b8: "Incorrect: your program runs the tool."
    opt_h9j2f7d3: "Incorrect: caching does not execute tools."
  explanation_summary: "Your program runs client tools and sends back the result."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/handle-tool-calls", scope_constraint: standard }
```

#### Option C: Compact standalone `ccdv-f` example (prefixed IDs, `learner_label`, empty `out_of_scope_rules`)

Any registered production **Exam** code (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`) validates cleanly with `pnpm content:cli validate --public-only --dir <dir>` in a normal shell using the registry and `syllabus.yaml` alone—without requiring a registered contract entry. The example's **Topics** and **Task Statements** are made up, so they carry their own `learner_label`; in the real **Course**, use the IDs from the generated contract reference (see Option D). The standalone Developer – Foundations (`ccdv-f`) example below demonstrates prefixed entity IDs (`ccdvf-`), an **Exam Domain** beyond `d5` (`ccdvf-d6`), underscore widget asset IDs (`ccdvf_<slug>` with save keys `<= 60` chars), single-line `learner_label` descriptions, `topic_study_order`, empty `out_of_scope_rules: []`, and streaming/OAuth copy and `source_refs` (allowed on `ccdv-f`, blocked on `ccar-f`):

```text
/tmp/ccdv-f-check/
├── release-manifest.yaml
├── syllabus.yaml
├── lessons/ccdvf-streaming-lesson.yaml
└── assets/
    ├── ccdvf_stream_events_lab.yaml
    ├── ccdvf_stream_quiz_1.yaml
    ├── ccdvf_stream_quiz_2.yaml
    └── ccdvf_stream_quiz_3.yaml
```

<!-- BEGIN:CCDV_F_STANDALONE_EXAMPLE -->

`release-manifest.yaml`:

<!-- ccdv-f-example:file=release-manifest.yaml -->
```yaml
schema_version: 1
version_label: local-ccdv-f-check-v1
pinecone_namespace: ccdv-f-local-v1
syllabus: syllabus.yaml
lessons:
  - lessons/ccdvf-streaming-lesson.yaml
widget_assets:
  - assets/ccdvf_stream_events_lab.yaml
  - assets/ccdvf_stream_quiz_1.yaml
  - assets/ccdvf_stream_quiz_2.yaml
  - assets/ccdvf_stream_quiz_3.yaml
topic_tests: []
mock_exams: []
approvals: approvals.yaml
```

`syllabus.yaml`:

<!-- ccdv-f-example:file=syllabus.yaml -->
```yaml
syllabus_scope: subset
course_id: ccdv-f-v1.1
title: Developer – Foundations Local Check
exam_code: ccdv-f
exam_guide_version: "1.1"
summary: Compact Developer – Foundations subset syllabus covering Messages API streaming and OAuth.
exam_domains:
  - { domain_id: ccdvf-d1, title: "Messages API Requests & Streaming", weight_percent: 15, display_order: 1 }
  - { domain_id: ccdvf-d6, title: "OAuth & MCP Client Integration", weight_percent: 15, display_order: 2 }
task_statements:
  - task_statement_id: ccdvf-stream-events
    domain_id: ccdvf-d1
    title: "Consume Messages API text/event-stream responses and content_block_delta frames"
    learner_label: "Reading streamed Messages API replies from start to finish"
    description: "Handle SSE streaming events and assemble final assistant content blocks."
    exam_guide_version: "1.1"
    is_v1_2_addition: false
    display_order: 1
  - task_statement_id: ccdvf-oauth-clients
    domain_id: ccdvf-d6
    title: "Configure OAuth 2.0 client flows for remote MCP servers"
    learner_label: "Connecting apps to remote MCP servers using OAuth"
    description: "Manage OAuth 2.0 authorization and refresh flows for remote MCP hosting."
    exam_guide_version: "1.1"
    is_v1_2_addition: false
    display_order: 2
topics:
  - topic_id: ccdvf-topic-streaming
    domain_id: ccdvf-d1
    title: "Messages API Streaming"
    summary: "Consume text/event-stream responses incrementally."
    task_statement_ids: [ccdvf-stream-events]
    display_order: 1
  - topic_id: ccdvf-topic-oauth
    domain_id: ccdvf-d6
    title: "OAuth for Remote MCP Servers"
    summary: "Configure OAuth 2.0 authorization for MCP clients."
    task_statement_ids: [ccdvf-oauth-clients]
    display_order: 2
topic_study_order:
  - ccdvf-topic-oauth
  - ccdvf-topic-streaming
out_of_scope_rules: []
```

`lessons/ccdvf-streaming-lesson.yaml`:

<!-- ccdv-f-example:file=lessons/ccdvf-streaming-lesson.yaml -->
```yaml
lesson_id: ccdvf-streaming-lesson
topic_id: ccdvf-topic-streaming
title: "Messages API Streaming & OAuth Setup"
learner_title: "Streamed events and OAuth setup"
slug: ccdvf-streaming-lesson
display_order: 1
is_lab: false
learning_goal: "Process text/event-stream content_block_delta frames and OAuth 2.0 client headers."
summary: "Compact Developer – Foundations lesson demonstrating streaming and OAuth validation."
task_statement_ids: [ccdvf-stream-events]
v1_2_flags: []
core_source_refs:
  - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-f-v1.1", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
out_of_scope_guardrails: []
widget_asset_ids:
  - ccdvf_stream_events_lab
quiz_asset_ids:
  - ccdvf_stream_quiz_1
  - ccdvf_stream_quiz_2
  - ccdvf_stream_quiz_3
teaching_beats:
  - beat_id: stream_events_step
    title: "Handle streamed reply events"
    target_concept: "Read text/event-stream content_block_delta frames incrementally after OAuth 2.0 authorization."
    exam_traps: []
    check_goal: "Choose whether to flush text on each content_block_delta frame."
    asset_ids: [ccdvf_stream_events_lab]
    learner:
      title: "Read streamed reply events"
      explain: "When your app opens a Messages API streaming request, Claude replies over an HTTP `text/event-stream` connection instead of waiting for one final JSON payload. Each piece of text arrives in a `content_block_delta` frame until a closing `message_stop` frame signals the end. When your client also calls a remote MCP server, it authenticates with an OAuth 2.0 bearer credential on connection setup. Your program decides how to handle incoming frames while the stream runs."
      try_it: "Pick a guess, click Run, and compare both handling choices."
      opener: "What changed for the person waiting on the screen when you switched modes?"
      starters:
        - "What arrives inside a content_block_delta frame?"
        - "When does a Messages API stream finish?"
        - "How does OAuth fit when calling a remote MCP server?"
```

`assets/ccdvf_stream_events_lab.yaml`:

<!-- ccdv-f-example:file=assets/ccdvf_stream_events_lab.yaml -->
```yaml
asset_id: ccdvf_stream_events_lab
lesson_id: ccdvf-streaming-lesson
widget_kind: what_if_lab
title: "Handle streamed reply frames"
task_statement_ids:
  - ccdvf-stream-events
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
lab:
  form: guess_and_run
  goal: "Show Claude's reply as soon as text arrives over text/event-stream."
  controls:
    - type: options
      id: handler_mode
      label: "When each content_block_delta arrives"
      start: buffer_all
      options:
        - { id: buffer_all, label: "Hold all chunks until message_stop" }
        - { id: render_delta, label: "Append each text delta right away" }
  guess:
    label: "What do you think the reader sees first?"
    options:
      - { id: instant, label: "Text appears incrementally" }
      - { id: blank, label: "A blank screen until the end" }
  rows:
    - id: reader_view
      title: "Browser view during a 6-second SSE streaming reply"
      outcomes:
        - when: { handler_mode: buffer_all }
          right: false
          text: "The screen stays blank for 6 seconds until message_stop arrives, losing the benefit of streaming."
        - when: { handler_mode: render_delta }
          right: true
          text: "Text appears as each content_block_delta arrives over text/event-stream, while OAuth headers stay on the connection setup."
  results:
    - when: { reader_view: false }
      line: "The reply waited until the end."
      why: "Buffering every content_block_delta until message_stop hides streaming progress from the reader."
    - when: { reader_view: true }
      line: "The reply streamed live."
      why: "Appending each content_block_delta lets the interface display text as soon as it arrives."
```

`assets/ccdvf_stream_quiz_1.yaml`:

<!-- ccdv-f-example:file=assets/ccdvf_stream_quiz_1.yaml -->
```yaml
asset_id: ccdvf_stream_quiz_1
lesson_id: ccdvf-streaming-lesson
widget_kind: concept_check
title: "Streamed Reply Check 1"
check_id: chk_ccdvf_stream_q1
check_kind: single_choice
covers_beat_id: stream_events_step
task_statement_ids: [ccdvf-stream-events]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
prompt_markdown: "Which SSE streaming event carries incremental text chunks from Claude?"
options:
  - { option_id: opt_k7m2p9x4, label: "The message_stop event" }
  - { option_id: opt_v3n8q5r2, label: "The content_block_delta event" }
  - { option_id: opt_w4c6t1b8, label: "The message_start handshake header" }
  - { option_id: opt_h9j2f7d3, label: "The ping heartbeat, sent before text runs" }
server_only:
  correct_option_ids: [opt_v3n8q5r2]
  per_option_rationales:
    opt_k7m2p9x4: "Incorrect: message_stop signals that the stream has finished."
    opt_v3n8q5r2: "Correct: content_block_delta delivers incremental text pieces."
    opt_w4c6t1b8: "Incorrect: message_start opens the response envelope without text."
    opt_h9j2f7d3: "Incorrect: ping events keep the connection alive with no text."
  explanation_summary: "Each content_block_delta frame carries the next slice of streamed output."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
```

`assets/ccdvf_stream_quiz_2.yaml`:

<!-- ccdv-f-example:file=assets/ccdvf_stream_quiz_2.yaml -->
```yaml
asset_id: ccdvf_stream_quiz_2
lesson_id: ccdvf-streaming-lesson
widget_kind: concept_check
title: "Streamed Reply Check 2"
check_id: chk_ccdvf_stream_q2
check_kind: single_choice
covers_beat_id: stream_events_step
task_statement_ids: [ccdvf-stream-events]
source_refs:
  - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
prompt_markdown: "What response format does Messages API streaming send to your client?"
options:
  - { option_id: opt_m4p8r2t6, label: "Plain text paragraphs" }
  - { option_id: opt_n9q3v7w5, label: "Binary protobuf framing bytes" }
  - { option_id: opt_b6c2f8k4, label: "An HTTP text/event-stream body" }
  - { option_id: opt_d5g7h3j9, label: "A zipped JSON archive, sent after shutdown" }
server_only:
  correct_option_ids: [opt_b6c2f8k4]
  per_option_rationales:
    opt_m4p8r2t6: "Incorrect: streamed replies arrive as structured SSE frames."
    opt_n9q3v7w5: "Incorrect: the Messages API uses SSE frames rather than protobuf."
    opt_b6c2f8k4: "Correct: streaming responses use HTTP text/event-stream framing."
    opt_d5g7h3j9: "Incorrect: chunks stream live rather than arriving in a zipped file."
  explanation_summary: "Messages API streaming uses HTTP text/event-stream server-sent events."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "platform/messages-streaming", scope_constraint: standard }
```

`assets/ccdvf_stream_quiz_3.yaml`:

<!-- ccdv-f-example:file=assets/ccdvf_stream_quiz_3.yaml -->
```yaml
asset_id: ccdvf_stream_quiz_3
lesson_id: ccdvf-streaming-lesson
widget_kind: concept_check
title: "Streamed Reply Check 3"
check_id: chk_ccdvf_stream_q3
check_kind: single_choice
covers_beat_id: stream_events_step
task_statement_ids: [ccdvf-stream-events]
source_refs:
  - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
prompt_markdown: "Where does a client attach its OAuth 2.0 credential when opening a remote MCP request?"
options:
  - { option_id: opt_q8w2x4z6, label: "In the request bearer header" }
  - { option_id: opt_p3r7t5v9, label: "Inside each delta text" }
  - { option_id: opt_f5g9h2k7, label: "Inside an SSE comment heartbeat" }
  - { option_id: opt_c4d8m6n3, label: "Inside the message_stop footer, as metadata" }
server_only:
  correct_option_ids: [opt_q8w2x4z6]
  per_option_rationales:
    opt_q8w2x4z6: "Correct: OAuth 2.0 credentials travel in the Authorization bearer header."
    opt_p3r7t5v9: "Incorrect: model output delta frames never carry client credentials."
    opt_f5g9h2k7: "Incorrect: SSE comment heartbeats are keep-alive lines from the server."
    opt_c4d8m6n3: "Incorrect: credentials are sent on the request, not returned in message_stop."
  explanation_summary: "Clients send OAuth 2.0 bearer credentials in the HTTP Authorization header."
  grading_source_refs:
    - { ref_type: doc_slug, ref_value: "mcp/oauth", scope_constraint: standard }
```

<!-- END:CCDV_F_STANDALONE_EXAMPLE -->

Run public-only validation in a normal shell:

```bash
pnpm content:cli validate --public-only --dir /tmp/ccdv-f-check
```

#### Option D: Adding a Lesson to the Developer – Foundations Course

1. Pick a `topic_id` from `content/courses/ccdv-f/syllabus.yaml` and one or more of its `task_statement_ids`. Do not add new ones.
2. Copy the Lesson, lab and three quiz files of Option C. Save the Lesson as `content/courses/ccdv-f/lessons/<topic_id>/<lesson_id>.yaml` and each widget as `content/courses/ccdv-f/assets/<topic_id>/<asset_id>.yaml`.
3. Change `topic_id`, `task_statement_ids`, `lesson_id` (`ccdvf-…`), `slug` and every `asset_id` (`ccdvf_…`, at most 53 characters). Make the same change everywhere an ID is repeated: `lesson_id` in each widget file, `widget_asset_ids`, `quiz_asset_ids`, each Step's `asset_ids`, and `covers_beat_id`.
4. Replace the source pages. Option C cites pages that this Course may not have. Use only slugs from the allowed list for `ccdv-f` above, in `source_refs`, `core_source_refs` and `grading_source_refs`.
5. Add exactly three `checked_facts` to the Lesson. Each `fact` is one sentence, and `steps` names the `beat_id`s it belongs to. Each Step's `pinned_source_refs` must list exactly the `sources` of its own facts, so a Step without a fact has none:

```yaml
checked_facts:
  - id: retry_after_is_seconds
    wrong_belief: "A client can retry a 429 at once."
    fact: "A 429 reply says in `retry-after` how many seconds to wait."
    sources: ["platform/rate-limits#rate-limits"]
    steps: ["beat_2_rate_limits"]
```

   The pinned sections of a Step and the exam guide text of its skills may have at most 24,000 characters together. Above that, the release check blocks the Course (`GATE3_STEP_PINS_TOO_LONG`). The tests use short made-up pages and can't see this, so choose small sections: one long section can fill a Step alone.

6. Balance the quiz options. `validate` blocks a set of Lesson quizzes when one simple habit, such as always picking the longest option, gets more than 30% right. With only three quizzes in an **Exam Domain**, a single such hit is 33% and fails.
7. In `content/courses/ccdv-f/release-manifest.yaml`, replace `lessons: []` and `widget_assets: []` with block lists, and add each file under its **Topic** comment.
8. Validate the whole **Course** and look for `"ok": true`:

```bash
pnpm content:cli validate --exam ccdv-f --public-only
```

#### Option E: Adding a Topic to a Professional Course

Several **Topics** are written at the same time. So every shared list has one spot per **Topic**, between a `BEGIN Topic` and an `END Topic` comment. Edit only the spot of your own **Topic**, and leave the comments and blank lines in place. The steps name the files of Architect – Professional. For Developer – Professional, read `ccdv-p` for `ccar-p`, `ccdvp` for `ccarp` and `CCDV_P` for `CCAR_P`.

1. Write each **Lesson**, widget and quiz file as in Option D, under `content/courses/ccar-p/`, with the prefixes `ccarp-` and `ccarp_`.
2. List the files in `release-manifest.yaml`. If a list is still `[]`, delete the `[]` after its name. Do the same in `exam-words.yaml`, `guide-differences.yaml` and `shared-lessons.yaml`.
3. For the first **Shared Lesson** of the **Course**, also remove the `# ` in front of `shared_lessons: shared-lessons.yaml` in `release-manifest.yaml`.
4. In `src/lib/content/ccar-p-contract.ts`, list in `docs` every official page that your **Lessons**, widgets and questions cite, with the **Task Statements** it supports. Add `page` only for a page that no other **Topic** or Foundations exam describes; the error message tells you. The golden queries of your **Topic** start to run with its first page. Developer – Professional needs at least two per **Topic**, so add one.
5. Put a page that may be linked but not quoted in `CCAR_P_LINK_ONLY_SOURCES` in `src/lib/lesson/official-urls.ts`, not in `docs`. Developer – Professional has no such list: it links only the pages in `APPROVED_EXTERNAL_SOURCES`.
6. Add your own **Lesson** IDs to `CCAR_P_OWN_LESSON_IDS` and your **Shared Lesson** IDs to `CCAR_P_SHARED_LESSON_IDS` in `tests/helpers/course-registry.ts`.
7. Update the contract reference above, then check the whole **Course**:

```bash
pnpm exec tsx scripts/generate-contract-reference.ts --write
pnpm content:cli validate --exam ccar-p --public-only
pnpm exec vitest run tests/content/professional-course-setup.test.ts tests/pinecone/professional-guide-and-eval.test.ts tests/helpers/course-registry.test.ts
```

#### What `pnpm content:cli validate` checks vs what you must run separately

- **Checked by `pnpm content:cli validate`:** YAML syntax (`uniqueKeys`), strict Zod schemas for all six lab forms, complete-table & permutation coverage, `assistant` JSON block arrays, range contiguity, `from_cache` math, `change_a_fact` single-solution & trick-round invariants, prefixed entity IDs & cross-exam clash guards, 60-character widget save-key limits & collision checks, `topic_study_order` & non-`ccar-f` `learner_label` (contract or syllabus), full RPC `dryRun` of every path/order/combination + reset, A2UI compilation + zero-secret serialization checks, per-Exam scope exclusions (built-in CCAR-F §17 text & 8 exam-scoped URL-subtree rules on `ccar-f`; `syllabus.out_of_scope_rules` and site-wide `authored_content_forbidden` on every **Exam**), and Lesson exam-word rules.
- **Not checked by `pnpm content:cli validate` (run separately for Course PRs):**
  - `pnpm test tests/a2ui/learner-copy-scanner.test.ts` — checks banned copy (`Request Lab`, `What-if Lab`, banned billing/quota `token` phrases under the split token rule, exam words inside assets).
  - Architect Foundations domain content tests (`tests/lesson/domain-1-content-open.test.ts`, `tests/content/domain-2-lessons-open.test.ts`, `tests/lesson/domain-5-content.test.ts`) — enforce the `60`–`120` word `explain` window and domain-specific bans.
  - `pnpm heights:check` — verifies opening widget height `<= 1,140 px` (also check tallest post-action/error state in E2E).
  - `pnpm look:check-overlap` — verifies frozen samples have zero overlap with the private graded bank.
  - Independent review — spoiler audit, line-by-line comparison of every reply/error against official docs, and exact-revision approval/adjudication sign-off (see below).

#### Independent exact-revision review and adjudication (ADR-0003, ADR-0004)

- **Independent reviewer sign-off:** Exact-revision approvals (`approvals/approvals.yaml` in the private content workflow) and written adjudications require an **independent reviewer** separate from the author—either a qualified human reviewer or a qualified, fresh AI review agent—recording its auditable identity, timestamp, exact `content_sha256` hash, and written evidence.
- **Preserved fail-closed gates:** Deterministic checks, private Exam Guide sample fingerprints, key-free blind solves, matching adjudications, and contract-driven release counts must all pass before publish; missing or invalid approval or adjudication evidence remains release-blocking.
- **Adjudication and blind-solve rules:** Use scoped, evidence-backed adjudication for resolvable near-duplicate (`near_duplicate` with matching `related_target_id`) and scope-boundary (`section_17_scope` with matching `rule_id`) flags. When a key-free blind solve disagrees with the authored answer key, rewrite the item and rerun independent blind solves, leaving the item blocked if any ambiguity remains.
- **Mastery carry-forward (`equivalent_refresh`):** An independent reviewer may confirm an `equivalent_refresh` (`confirmed_by` and `confirmed_at` plus a written `equivalent_refresh` adjudication) only with an audit record naming both exact revisions, confirming the same assessed **Task Statement** objective, and explaining why prior grading remains valid. Without that evidence, carry-forward stays blocked; `objective_changed` and `invalid_key` replacements never inherit **Mastery** evidence.

---

## 4. What Rebuilding Lessons 1.1.1, 2.2.1, and 5.1.1 Taught Us (for Spec 4)

Rebuilding all 12 Steps across Lessons 1.1.1, 2.2.1, and 5.1.1 surfaced seven practical rules that prevented rework in review rounds:

1. **Sequence concepts across Steps and gloss every technical term on first use.**
   In 1.1.1, jumping straight into `stop_reason` and `tool_use_id` overwhelmed beginners. Step 1 intentionally omits IDs and `stop_reason` so the learner first sees the basic request/tool/reply loop; Step 2 introduces `blocks`, `token`, `max_tokens`, and `stop_reason`; Step 3 introduces `tool_use_id`, `parallel tool calls`, and `is_error`. Even after the first pass, reviews caught unglossed words inside both prose and widget rows (`content`, `retryAfterMs` in milliseconds, `load at startup`, `cache entry`, `pitch`, and JSON-RPC top-level `error` vs tool `result`). Read every outcome row as a newcomer who has only seen earlier Steps.

2. **Check every reply, error, and claim against current official docs—not memory or older copy.**
   Several subtle wording fixes came directly from checking the live Anthropic and MCP specs:
   - Say **"By default, Claude remembers nothing between requests"** (the Messages API has opt-in beta message threads, and an unqualified claim can read like a data-retention promise).
   - Say **"Three drive most loops"** for `stop_reason` (`tool_use`, `end_turn`, `max_tokens`), never "the only three" (today's API lists nine values including `server_timeout` in beta).
   - For **tool search**, state that it keeps deferred definitions out of the *context window*—do not claim the HTTP request omits them (`tools` still sends every definition).
   - Keep **MCP `isError`** (camelCase) distinct from **Messages API `is_error`** (snake_case), and note that `errorCategory`, `isRetryable`, `retryAfterMs`, and `totalCount` are application conventions inside `content` text blocks, not standardized MCP protocol fields.
   - Phrase **lost-in-the-middle** as a gradient ("missed more often, not always; newer models do better"), not a guarantee of failure.
   - Make clear that **prompt caching** reuses reading work (not finished answers) and does not shrink context-window occupancy.

3. **Budget vertical height for the tallest state, not just the opening state.**
   A lab that opens at 700 px can blow past `1,140 px` after clicking **Send** or when an error banner renders. In 5.1.1 Step 2 (`guides_request`), pretty-printing the assistant JSON across many lines exceeded `1,140 px` with an error banner visible; keeping `"content": [{"type": "text", "text": "..."}]` on one line inside the JSON object brought it comfortably under the cap. In 2.2.1 Step 2 (`error_fields_lab`), tightening `explain` and collapsing the inline JSON example to four short lines kept Cause 1 controls visible above the fold at `1512×850`. When a `guess_and_run` lab has more than four rows (like 2.2.1 Step 4's seven families), omitting `detail` triggers compact one-line rows automatically.

4. **Make every row in the result table truthful and consistent with the Lesson's own rule.**
   - In 1.1.1 Step 4 (`round_limit_lab`), an early range split warned against high limits (`26–50`), contradicting the Step's rule to set the cap well above a normal job. Collapsing `15–50` into one range and explicitly explaining the `8 + 1` off-by-one round removed the contradiction.
   - In 5.1.1 Step 3 (`pitches_request`), splitting the trimmed-success row into "lean" vs "kept unnecessary photos" gave honest feedback when learners left ~6,000 extra photo tokens ticked.
   - In 5.1.1 Step 1 (`tools_request`), distinguishing "all 50 tools" from "arrival + some extras" avoided overclaiming that extra tools *always* cause a wrong tool call while still showing why unused tools crowd the window.
   - In 2.2.1 Step 2 (`error_fields_lab`), pairing `one_row: true` with a `joined: true` tick control kept each cause's category and retry toggle together, and listing each category's fixed help line in `try_it` made their independent interaction obvious without giving away the winning pair.

5. **Audit spoilers across `explain`, `try_it`, `opener`, `starters`, and widget text.**
   Review rounds repeatedly found subtle spoilers outside the widget itself: a sample number in `explain` (`"such as 25 rounds"`), a directional hint in `try_it`, or an `opener` that assumed a specific screen layout or named where a note belonged. Keep `try_it` to one short action per sentence, keep `opener` layout-agnostic, and never name the winning setting, order, or number threshold anywhere before the learner discovers it.

6. **Track every fact taught by retired widgets so nothing is silently lost.**
   Before deleting a replaced `concept_check` or `scenario_walkthrough`, list every fact from its stem, options, and rationales—especially nuances that have no control of their own (such as "telling Claude the round limit doesn't stop the counter", "expired credentials still need a person: `isRetryable: false`", "keep the MCP server running after a timeout", or "do counting in code"). Place each fact into `explain`, a solved `note`, or `why` text. After removing Step Quick checks, always re-run `pnpm content:cli validate` because removing them changes the denominator of the blind-guessing check.

7. **Update Tutor grounding alongside the widgets.**
   When a Step switches to a Request Lab or What-if Lab, update the Lesson's `checked_facts`, `pinned_source_refs`, `another_way_simulators`, and each asset's `tutor_notes` (especially what the Tutor must *not* spoil before the learner tries). Keep `check_goal` accurate so authors and reviewers can see what the new widget tests at a glance.

---

## 5. Multiple-Response Questions

Some **Exams** include 4-option (`A`–`D`) **Multiple-Response Questions** in **Topic Tests** and **Mock Exams** where the learner must select **two** or **three** correct options with exact-set grading and zero partial credit. Every object in a graded item is `.strict()`—extra or misspelled keys fail validation immediately.

### 5.1 Required and optional graded-item YAML fields

| Field | Required | Rules |
|---|---|---|
| `item_id` | Yes | Unique ID within the form. Non-`ccar-f` **Exams** use `<p>-q-<slug>-<NN>` (two or more zero-padded digits, e.g., `ccdvp-q-batch-01`). |
| `slot_id` | Topic Tests: Yes; Mock Exams: Optional | Stable active-slot identifier (`<p>-slot-<slug>-<NN>` for non-`ccar-f`). Must be unique among active items in the form. |
| `primary_task_statement_id` | Yes | Valid **Task Statement** ID listed in `syllabus.yaml` (`<p>-<slug>` for non-`ccar-f`, or `1.1`–`5.6` for `ccar-f`). |
| `difficulty` | Yes | One of `foundational`, `applied`, `architectural` (legacy aliases `easy`, `medium`, `hard` also parse). |
| `pick_count` | Multiple-Response only | Integer `2` or `3` (**no default**). Single-answer items **must omit** `pick_count` (never set `null` or `1`) so canonical JSON hashing stays unchanged. |
| `stem_markdown` | Yes | Question stem (`>= 10` chars). On Multiple-Response Questions, must explicitly state the pick count (see Section 5.3). |
| `options` | Yes | Exactly `4` options (`A`–`D`), each `{ option_id, text_markdown, distractor_flaw_type? }`. Each `option_id` must be an opaque lowercase token (`/^[a-z][a-z0-9_]{5,31}$/`, core after `opt_` `>= 6` chars, non-sequential, no hinting words such as `opt_a`, `opt_1`, `opt_correct`, or `opt_wrong`). |
| `answer_key.correct_option_id` | Yes | Must match an `option_id` in `options`. On Multiple-Response Questions, must mirror `answer_key.correct_option_ids[0]` (the first correct option in authored order). |
| `answer_key.correct_option_ids` | Multiple-Response only | Array of `pick_count` (`2` or `3`) distinct `option_id`s (**no default**; omitted on single-answer items). Must appear together with `pick_count` or neither. |
| `answer_key.per_option_rationales` | Yes | Map containing one rationale (`>= 8` chars) for **every** one of the four `option_id`s, with no missing or unknown keys. |
| `answer_key.explanation_summary` | Yes | Concise summary (`>= 10` chars) explaining why the correct set wins. |
| `answer_key.grading_source_refs` | Yes | Non-empty array (`>= 1`) of `{ ref_type, ref_value, scope_constraint }` (`ref_type` is `doc_slug` with no `#`, or `section_key` containing `#`; `scope_constraint` is `standard` or `conceptual_only`). |
| `content_version`, `secondary_task_statement_ids`, `source_refs`, `teaching_steps`, `status`, `supersedes`, `section_17_boundary_note` | Optional | `content_version` (integer `>= 1`, default `1`); `secondary_task_statement_ids` (distinct Task Statement IDs, never repeating `primary_task_statement_id`); `source_refs` (same shape as `grading_source_refs`); `teaching_steps` (`1`–`2` `{ lesson_id, beat_id }` entries); `status` (`active` or `retired`, default `active`). |

### 5.2 Ordering, mirroring, and distractor flaw types

- **Both-or-neither rule:** Declare `pick_count` and `answer_key.correct_option_ids` together on every Multiple-Response Question, and omit **both** on every single-answer item (never `null`).
- **Authored option order:** List `answer_key.correct_option_ids` in the **exact order** those options appear in `options[]` (strictly increasing index).
- **Mirrored scalar:** Set `answer_key.correct_option_id` equal to `answer_key.correct_option_ids[0]`.
- **Distractor flaw types:**
  - Every **correct** option (listed in `answer_key.correct_option_ids`) must set `distractor_flaw_type: null` or omit `distractor_flaw_type`.
  - Every **wrong** option (not in `answer_key.correct_option_ids`) must set `distractor_flaw_type` to one of the **six canonical tags**:
    1. `probabilistic_vs_deterministic`
    2. `over_engineering`
    3. `invented_or_misnamed_mechanic`
    4. `wrong_scope_or_precedence`
    5. `broken_error_or_escalation_handling`
    6. `context_sla_or_isolation_mismatch`

### 5.3 Stem wording rule

Every Multiple-Response Question's `stem_markdown` must explicitly instruct the learner with **`choose`**, **`select`**, or **`pick`** paired with **`two` / `2`** (for `pick_count: 2`) or **`three` / `3`** (for `pick_count: 3`), matched case-insensitively (for example, `"Choose two."`, `"Select 2 actions."`, or `"Pick three."`).

- Stems that omit the pick count (e.g., `"Which statements apply?"`), contradict `pick_count` (e.g., `"Choose three."` on a `pick_count: 2` item), or give a range (e.g., `"Choose two or three."`) fail schema and QA validation.

### 5.4 Blind-solve and approval fields

- **Independent blind-solve records (`blind_solve_reviews[]`):** Optional `selected_option_ids` (`1`–`3` distinct opaque `option_id`s, no default; omit on single-answer items). On Multiple-Response Questions, `selected_option_ids` is **required**, `selected_option_id` must equal `selected_option_ids[0]`, and Gate 2 checks agreement by **order-independent exact set equality** against `answer_key.correct_option_ids`.
- **Inline approvals (`approvals[]`):** Optional `blind_solve_selected_option_ids` (`1`–`3` distinct opaque `option_id`s, no default; omit on single-answer items). When set, `blind_solve_selected_option_id` is required and must equal `blind_solve_selected_option_ids[0]`. Publishing persists `blind_solve_selected_option_ids` inside `content_releases.manifest_json.qa_metadata.approval_blind_solve` (omitted when absent) so Gate 2 activation rebuilds verify inline-approved Multiple-Response Questions identically.

### 5.5 Exam contract gate and blind-guessing check

- **Fail-closed contract gate:** Loader, QA, and Gate 2 refuse any item with `pick_count` or `answer_key.correct_option_ids` unless the Exam's server-only contract (`src/lib/content/exam-contracts.ts`) explicitly sets `mockShape.allowsMultipleResponse === true`. Validation **fails closed** when `allowsMultipleResponse` is `false` or when no contract is registered (`ccar-f` keeps `false`; `demo-f` and `ccdv-p` set `true`).
- **Luck-adjusted guessing check:** Random luck for a 4-option question is `1 / C(4, k)` (`1/4` for `k = 1`, `1/6` for `k = 2`, `1/4` for `k = 3`). On any **Topic Test** or **Mock Exam** containing a Multiple-Response Question, the blind-guessing cap is `ceil(itemCount * 1.2 * meanLuck)` (where `meanLuck` averages `1 / C(4, k)` across active items); on bank rollups (`all_topic_tests`, `all_mock_exams`), the cap is unrounded `1.2 * meanLuck`. Balance option lengths, joining punctuation, and qualifier words across right and wrong options so no blind heuristic favors the correct set.

### 5.6 Complete valid pick-2 YAML example

The item below passes `TopicTestItemSchema` and all Multiple-Response Question rules (using Developer – Professional `ccdvp-` IDs and opaque `opt_...` option IDs):

<!-- BEGIN:MULTIPLE_RESPONSE_EXAMPLE -->
```yaml
item_id: ccdvp-q-batch-01
content_version: 1
slot_id: ccdvp-slot-batch-01
primary_task_statement_id: ccdvp-batch-processing
secondary_task_statement_ids: []
difficulty: applied
pick_count: 2
stem_markdown: >
  A warehouse order service submits nightly invoice classification jobs through the Message
  Batches API and reconciles returned rows into its shipping ledger. Which two practices
  ensure reliable batch reconciliation without duplicating ledger writes? Choose two.
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/batch-processing"
    scope_constraint: standard
status: active
options:
  - option_id: opt_b7n4x2k9
    text_markdown: >
      Assume returned JSONL lines mirror submission order, skip row identifiers, and overwrite
      existing ledger records sequentially.
    distractor_flaw_type: broken_error_or_escalation_handling
  - option_id: opt_m3q8v5p2
    text_markdown: >
      Assign each batch item a unique `custom_id` tied to the invoice ID so returned results map
      reliably back to ledger rows.
    distractor_flaw_type: null
  - option_id: opt_r9w2f6t4
    text_markdown: >
      Inspect each result entry status and handle `errored` or `expired` outcomes explicitly
      rather than treating them as successes.
    distractor_flaw_type: null
  - option_id: opt_h4c7j3z8
    text_markdown: >
      Keep an open HTTP stream for twenty-four hours so the server pushes finished batch rows.
    distractor_flaw_type: invented_or_misnamed_mechanic
answer_key:
  correct_option_id: opt_m3q8v5p2
  correct_option_ids:
    - opt_m3q8v5p2
    - opt_r9w2f6t4
  per_option_rationales:
    opt_b7n4x2k9: "Batch JSONL outputs are not guaranteed to match submission order, so positional matching corrupts invoice rows."
    opt_m3q8v5p2: "Using a unique custom_id per invoice lets your reconciler match every returned batch row deterministically."
    opt_r9w2f6t4: "Checking per-item result status catches errored and expired rows before writing incomplete data to the ledger."
    opt_h4c7j3z8: "Message Batches are asynchronous polled jobs, not twenty-four-hour HTTP streams."
  explanation_summary: >
    Reliable Message Batches reconciliation pairs a unique custom_id on every request with
    explicit per-result status handling for succeeded, errored, and expired outcomes.
  grading_source_refs:
    - ref_type: doc_slug
      ref_value: "platform/batch-processing"
      scope_constraint: standard
```
<!-- END:MULTIPLE_RESPONSE_EXAMPLE -->

### 5.7 Lesson Concept Checks with `pick_count`

For **Lesson** `concept_check` widget assets (`widget_kind: concept_check`), authors may optionally declare `pick_count` (`2` or `3`, **no default**) when `check_kind: multi_select` so the learner sees an explicit pick count in the existing widget header:

- **`multi_select` only:** Schema and compiler validation reject `pick_count` on `single_choice` and `spot_the_bug` Concept Checks, as well as any value other than `2` or `3` (including `1`, `4`, or `null`).
- **Exact distinct match:** When `pick_count` is set, it must equal the number of **distinct** entries in `server_only.correct_option_ids`.
- **Header copy examples:**
  - `pick_count: 2` → header shows `"Choose 2 answers."`
  - `pick_count: 3` → header shows `"Choose 3 answers."`
  - `pick_count` omitted → preserves the existing `"Select all that apply"` header, existing `content_sha256` hashes, and existing approvals byte-for-byte.
- **No new controls or grading rules:** Unlike graded **Topic Test** and **Mock Exam** Multiple-Response Questions, Lesson Concept Checks keep their existing checkbox interaction and grading behavior (no selection cap or extra counter).

Compact valid `multi_select` Concept Check example with `pick_count: 2`:

```yaml
asset_id: ccdvp_batch_status_check
lesson_id: ccdvp-batch-lesson
widget_kind: concept_check
title: "Batch reconciliation rules"
check_id: chk_ccdvp_batch_rules
check_kind: multi_select
pick_count: 2
task_statement_ids:
  - ccdvp-batch-processing
source_refs:
  - ref_type: doc_slug
    ref_value: "platform/batch-processing"
    scope_constraint: standard
prompt_markdown: "Which two practices keep nightly batch reconciliation safe from mismatched rows?"
options:
  - { option_id: opt_m3q8v5p2, label: "Attach a unique custom_id to every request" }
  - { option_id: opt_r9w2f6t4, label: "Check each result status for errored or expired rows" }
  - { option_id: opt_b7n4x2k9, label: "Match returned JSONL rows strictly by line position" }
  - { option_id: opt_h4c7j3z8, label: "Keep a 24-hour open HTTP stream per batch" }
server_only:
  correct_option_ids:
    - opt_m3q8v5p2
    - opt_r9w2f6t4
  per_option_rationales:
    opt_m3q8v5p2: "Correct: unique custom_id values map returned batch rows back to the right record."
    opt_r9w2f6t4: "Correct: checking result status catches errored and expired rows before writes."
    opt_b7n4x2k9: "Incorrect: JSONL output order is not guaranteed to match submission order."
    opt_h4c7j3z8: "Incorrect: Message Batches are asynchronous polled jobs, not open HTTP streams."
  explanation_summary: "Pair unique custom_id identifiers with explicit per-row status checks."
  grading_source_refs:
    - ref_type: doc_slug
      ref_value: "platform/batch-processing"
      scope_constraint: standard
```

### 5.8 Standalone Developer – Professional example

Developer – Professional is the only **Exam** of the four with **Multiple-Response Questions**. The three files below are a small `ccdv-p` **Course** with one **Topic Test**: one question with two right answers and one with three. The questions are made up. Real ones live in the private repo only, so never copy a real one here.

<!-- BEGIN:CCDV_P_STANDALONE_EXAMPLE -->

`release-manifest.yaml`:

<!-- ccdv-p-example:file=release-manifest.yaml -->
```yaml
schema_version: 1
version_label: local-ccdv-p-check-v1
pinecone_namespace: ccdv-p-local-v1
syllabus: syllabus.yaml
lessons: []
widget_assets: []
topic_tests:
  - topic-tests/ccdvp-tt-reliability.yaml
mock_exams: []
approvals: approvals.yaml
```

`syllabus.yaml`:

<!-- ccdv-p-example:file=syllabus.yaml -->
```yaml
syllabus_scope: subset
course_id: ccdv-p-v1.0
title: Developer – Professional Local Check
exam_code: ccdv-p
exam_guide_version: "1.0"
summary: One Topic of Developer – Professional with its Topic Test.
exam_domains:
  - { domain_id: ccdvp-d2, title: "Production Integration, Reliability, and Knowledge Grounding", weight_percent: 20, display_order: 2 }
task_statements:
  - task_statement_id: ccdvp-reliability-engineering-for-claude-services
    domain_id: ccdvp-d2
    title: "Reliability Engineering for Claude Services"
    description: "Keep an app working while Claude or another service is slow or down."
    exam_guide_version: "1.0"
    is_v1_2_addition: false
    display_order: 5
topics:
  - topic_id: ccdvp-reliability
    domain_id: ccdvp-d2
    title: "Made-up title for this check"
    summary: "Keep a live app working when a service fails."
    task_statement_ids: [ccdvp-reliability-engineering-for-claude-services]
    display_order: 1
topic_study_order: [ccdvp-reliability]
out_of_scope_rules: []
```

`topic-tests/ccdvp-tt-reliability.yaml`:

<!-- ccdv-p-example:file=topic-tests/ccdvp-tt-reliability.yaml -->
```yaml
form_id: ccdvp-tt-reliability
stable_form_id: ccdvp-tt-reliability
form_kind: topic_test
form_role: end_of_topic
topic_id: ccdvp-reliability
title: "Topic Test: Made-up Example"
slug: ccdvp-tt-reliability
display_order: 1
description: "Two made-up questions, one with two right answers and one with three."
items:
  - item_id: ccdvp-q-example-01
    content_version: 1
    slot_id: ccdvp-slot-example-01
    primary_task_statement_id: ccdvp-reliability-engineering-for-claude-services
    secondary_task_statement_ids: []
    difficulty: applied
    pick_count: 2
    stem_markdown: >
      A garden shop answers customers with Claude. On a busy morning the API starts to return rate
      limit errors, and every worker of the app tries again at once. Which two changes keep the app
      working without adding to the overload? Choose two.
    source_refs:
      - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
    status: active
    options:
      - option_id: opt_t6n2w8k3
        text_markdown: "Give each worker its own API key, so that it gets a separate rate limit."
        distractor_flaw_type: invented_or_misnamed_mechanic
      - option_id: opt_c9r4j7m5
        text_markdown: "Wait for the time in the `retry-after` header before the next attempt."
        distractor_flaw_type: null
      - option_id: opt_x3h8p2v6
        text_markdown: "Stop after a few attempts and offer the customer a call from the shop."
        distractor_flaw_type: null
      - option_id: opt_z5d7q9b4
        text_markdown: "Repeat the request in a tight loop so that one of the workers gets through soon."
        distractor_flaw_type: broken_error_or_escalation_handling
    answer_key:
      correct_option_id: opt_c9r4j7m5
      correct_option_ids: [opt_c9r4j7m5, opt_x3h8p2v6]
      per_option_rationales:
        opt_t6n2w8k3: "Keys of one organization share its limits, so more keys add no room."
        opt_c9r4j7m5: "The header says how long to wait, so the next attempt can succeed."
        opt_x3h8p2v6: "A limit on attempts ends the extra load, and the customer still gets help."
        opt_z5d7q9b4: "A tight loop sends more requests at the moment when there is no room for them."
      explanation_summary: "Wait as long as the reply says, and stop after a few attempts with a way out."
      grading_source_refs:
        - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }

  - item_id: ccdvp-q-example-02
    content_version: 1
    slot_id: ccdvp-slot-example-02
    primary_task_statement_id: ccdvp-reliability-engineering-for-claude-services
    secondary_task_statement_ids: []
    difficulty: architectural
    pick_count: 3
    stem_markdown: >
      An agent books repair visits through a tool. The booking service times out, and the app can't
      tell whether the visit was booked. Which three steps keep a customer from getting two visits?
      Choose three.
    source_refs:
      - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
    status: active
    options:
      - option_id: opt_g2f6s8y3
        text_markdown: "Send the same idempotency key with the second attempt as with the first."
        distractor_flaw_type: null
      - option_id: opt_k4v9n3t7
        text_markdown: "Tell Claude in the system prompt to book one visit for a customer."
        distractor_flaw_type: probabilistic_vs_deterministic
      - option_id: opt_w8m5c2r6
        text_markdown: "Ask the booking service for the customer's visits before trying again."
        distractor_flaw_type: null
      - option_id: opt_j7b3x9h4
        text_markdown: "Save the booked visit where the next worker can read it."
        distractor_flaw_type: null
    answer_key:
      correct_option_id: opt_g2f6s8y3
      correct_option_ids: [opt_g2f6s8y3, opt_w8m5c2r6, opt_j7b3x9h4]
      per_option_rationales:
        opt_g2f6s8y3: "With one key for all attempts, the service can see that it is the same visit."
        opt_k4v9n3t7: "An instruction makes a double booking less likely, but code has to rule it out."
        opt_w8m5c2r6: "The list of visits shows whether the lost attempt went through."
        opt_j7b3x9h4: "A saved result lets a worker that takes over skip the finished booking."
      explanation_summary: "Make each attempt recognizable, look before a retry, and save what is done."
      grading_source_refs:
        - { ref_type: doc_slug, ref_value: "exam-guide/ccdv-p-v1.0", scope_constraint: standard }
```

<!-- END:CCDV_P_STANDALONE_EXAMPLE -->

Save the files under `/tmp/ccdv-p-check` and look for `"ok": true`. Leave out `--public-only`, because it skips the questions. The warnings are expected: two questions without **Lessons** are too few for some checks.

```bash
pnpm content:cli validate --exam ccdv-p --dir /tmp/ccdv-p-check
```
