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

Introclaude prepares for four Anthropic **Exams**—Architect – Foundations (`ccar-f`), Developer – Foundations (`ccdv-f`), Architect – Professional (`ccar-p`), and Developer – Professional (`ccdv-p`)—with one **Course** per **Exam**. Scope exclusions, allowed documentation sources, and structural identifiers are defined **per Exam** by each **Exam**'s contract and schemas rather than by a single site-wide list:

- **Per-Exam scope and allowed docs:** Each **Exam**'s scope boundaries, `conceptual_only` topics, allowed official and approved outside documentation sources (ADR-0002), and exclusion rules come from that **Exam**'s contract. Topics excluded from Architect Foundations (such as prompt-caching syntax, `count_tokens`, streaming/SSE, OAuth, computer use, embeddings, fine-tuning, or third-party cloud providers) may be in scope for another **Exam** when its contract includes them.
- **Prefixed IDs:** Architect Foundations (`ccar-f`) keeps its existing unprefixed IDs, while the other three **Exams** use non-colliding ID prefixes—`ccdvf-` (Developer – Foundations), `ccarp-` (Architect – Professional), and `ccdvp-` (Developer – Professional)—governed by each **Exam**'s contract and schemas.
- **Multi-domain folders and `out_of_scope_rules`:** Asset folders (`domain-1` through `domain-<n>`) follow each **Exam**'s **Exam Domains** (five to eight **Exam Domains** per **Exam**), and each **Exam**'s contract and schemas govern whether `out_of_scope_rules` in `syllabus.yaml` is populated or optionally left empty when an **Exam** declares no separate out-of-scope rules.
- **Current validation examples:** The YAML schemas and standalone validation examples in Section 3 remain Architect Foundations examples so every snippet in this guide still passes `pnpm content:cli validate` today. Updated multi-exam schema guidance, a compact second-exam example, and a generated contract reference arrive in #204.

#### Architect Foundations

For **Architect Foundations** (`ccar-f`, CCAR-F v1.2), respect CCAR-F §17 and `conceptual_only` boundaries—do not mention out-of-scope implementation syntax or topics in Architect Foundations **Lesson** or widget asset text:

- Never include `cache_control`, `ephemeral_cache`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `count_tokens`, `tiktoken`, `bpe_tokenizer`, `sse`, `text/event-stream`, `content_block_delta`, `oauth`, `screenshot`, `computer_use`, `embeddings`, `fine-tuning`, or third-party cloud providers (Bedrock, Vertex, and Foundry).

### 2.3 Learner-facing copy rules (scanner-enforced)

Every learner-facing string in a lab asset (the asset `title` and every non-ID string in `lab`, including `change_a_fact`'s `rounds[].replies` values) is scanned by `tests/helpers/learner-copy-scanner.ts` and the scope exclusion scanner (currently CCAR-F §17 for Architect Foundations):

- **Never show `"Request Lab"` or `"What-if Lab"` on screen.** Also never show `RequestLab`, `WhatIfLab`, `ConfigInspector`, `ScenarioWalkthrough`, `Concept Check`, `A2UI`, `TS 1.x`, `Task Statement`, `archetype`, `$0`, software versions like `v1.0.0`, or title-cased `Topic Tests` / `Mock Exams` (and per the glossary, never display prefixed exam IDs such as `ccdvf-…`, `ccarp-…`, or `ccdvp-…` in learner-facing text).
- **Split `token` copy rule (Lesson/widget/syllabus YAML vs app UI and Tutor chrome):** The copy check splits into two surfaces so **Lessons** can teach Claude API sizing and token economics while Introclaude's own interface never displays app running costs or billing units:
  - **Lesson, widget, and syllabus YAML (API-economics rule):** Applies to `scanLessonYamlForBannedTerms`, widget-asset YAML (`extractLearnerStringsFromAssetYaml`), syllabus YAML (`extractLearnerStringsFromSyllabusYaml`), `TOKENS_AS_COST_RE`, and the widget-column layout browser check.
    - **Allowed:** Size and context-window units (`"About 52,000 of 200,000 tokens"`, `"most models hold 1,000,000 tokens"`, `"A token is a piece of text"`) and Claude API token-economics terms: `token budget`, `token usage`, `token limit`, `token cost`, `tokens cost`, `tokens used`, `tokens per request`, `tokens per turn`, `completion token`, `completion tokens`, and parenthetical token counts such as `(12,000 tokens)`.
    - **Still rejected:** `$0`, `$0 tokens`, `0 tokens`, `tokens billed`, `tokens spent`, `token burn`, `token quota`, and every internal-jargon rule listed above.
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

Every object in both lab schemas is `.strict()`—any typo or extra key fails validation immediately. The YAML schemas and standalone examples below stay on Architect Foundations (`ccar-f`) IDs and layout so every example passes `pnpm content:cli validate` today; per-Exam prefixed IDs (`ccdvf-`, `ccarp-`, `ccdvp-`), multi-domain folders, and optional empty `out_of_scope_rules` are governed by each **Exam**'s contract and schemas (updated schema guidance and contract reference arrive in #204).

### 3.1 Common asset envelope (required on every lab file)

```yaml
asset_id: asset_d1_t1_l1_my_lab        # Unique across the release
lesson_id: topic-1-1-lesson-1          # Must match a Lesson in the release
widget_kind: request_lab               # "request_lab" or "what_if_lab"
title: "Short learner-facing title"    # Never contains "Request Lab" or "What-if Lab"
task_statement_ids:
  - "1.1"                              # One or more Task Statements in syllabus.yaml ("1.1"–"5.6")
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

#### What `pnpm content:cli validate` checks vs what you must run separately

- **Checked by `pnpm content:cli validate`:** YAML syntax (`uniqueKeys`), strict Zod schemas for all six lab forms, complete-table & permutation coverage, `assistant` JSON block arrays, range contiguity, `from_cache` math, `change_a_fact` single-solution & trick-round invariants, full RPC `dryRun` of every path/order/combination + reset, A2UI compilation + zero-secret serialization checks, per-Exam scope exclusions (currently CCAR-F §17 for Architect Foundations), and Lesson exam-word rules.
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
