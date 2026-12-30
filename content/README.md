# Introspect Content Releases & YAML Authoring Contracts

All **Course** content (**Exam Domains**, **Task Statements**, **Topics**, **Lessons**, authored A2UI **Interactive Widget** assets) and graded assessments (**Topic Tests**, **Mock Exams**, **Scenarios**, items, and server-only answer keys) are authored as typed YAML and published idempotently to Neon Postgres via `pnpm content:cli` (`ADR-0004`).

> Graded **Topic Tests**, **Mock Exams**, exact-revision `approvals/approvals.yaml`, and official Exam Guide v1.2 sample fingerprints (`fingerprints/exam-guide-v1.2-samples.{yaml,json}`) for production releases live in the private graded-content repository (`SiddharthMuramkar/introspect-content`, checked out into gitignored `content-private/`) and are merged via `--private-dir` and `--fingerprints-file`. Public fixtures under `content/fixtures/milestone-1/` exist for automated contract and Release CLI integration testing only.

## Directory Contract

```text
<public-content-dir>/ (content/)
├── release-manifest.yaml              # Release inventory (public paths + private: refs) + pinecone_namespace
├── syllabus.yaml                      # Course, Exam Domains, Task Statements, Topics, §17 rules
├── lessons/domain-1..5/*.yaml         # Lesson blueprints (teaching_beats with per-beat learner block & 1 asset_id, core_source_refs, widget_asset_ids, 3 quiz_asset_ids)
└── assets/domain-1..5/*.yaml          # Referenced Interactive Widget assets (simulation_lab, config_inspector, concept_check, etc.)

<private-content-dir>/ (content-private/, SiddharthMuramkar/introspect-content)
├── topic-tests/domain-1..5/*.yaml     # Graded Topic Tests (referenced via private:topic-tests/...)
├── mock-exams/
│   ├── mock-1..4/                     # Scenario-based Mock Exams (e.g., Architect Foundations)
│   │   ├── manifest.yaml              # 120-min (7200s) Mock Exam manifest with scenarios: [...]
│   │   └── scenarios/*.yaml           # Ordered Scenarios (archetype A1–A6) + items
│   └── <prefix>mock-1.yaml            # Flat Mock Exams (e.g., demo-f / 70-question exams) with top-level items: [...]
├── approvals/approvals.yaml           # Exact-revision content_sha256 ledger + adjudications (private:approvals/approvals.yaml)
└── fingerprints/
    └── exam-guide-v1.2-samples.{yaml,json}  # Exam Guide sample fingerprints (passed via --fingerprints-file)
```

In v2, every **Lesson** YAML requires:
- `teaching_beats`: each **Teaching beat** requires `asset_ids` of exact length `1` (one **Interactive Widget** asset per beat) and a `learner` block (`title`, `explain`, `try_it`, `opener`, and `starters` of exact length `3`).
- Optional, for the **Tutor** only: `pinned_source_refs`, `excluded_source_refs` (section keys, `slug#section`) and `another_way_simulators` on a beat, and up to three `checked_facts` (`id`, `wrong_belief`, `fact`, `sources`, `official_url`, `steps`) at the end of the Lesson. Leave an unused field out; an empty list is refused. A pinned section always comes with the Step and an excluded one never; publishing chooses the rest (see [ADR-0002](../docs/adr/0002-official-only-pinecone-document-index.md#sources-per-step)).
- `quiz_asset_ids`: exact length `3` (the three ungraded **Concept Check** assets forming the **Lesson Quiz**).

## Mock Exams

A **Mock Exam** is a timed, closed-book assessment listed under `mock_exams:` in `release-manifest.yaml` (for example `private:mock-exams/mock-1/manifest.yaml` or `private:mock-exams/demof-mock-1.yaml`). Two mutually exclusive file shapes are supported depending on the Exam contract's `mockShape.scenariosEnabled` flag:

1. **Scenario-based Mock Exams** (`scenariosEnabled: true`, e.g., `ccar-f` Architect Foundations): declare `scenarios` and **omit** `items`.
2. **Flat Mock Exams** (`scenariosEnabled: false`, e.g., `demo-f` and 70-question flat exams): declare top-level `items` in intended `display_order` (starting at 1) and **omit** `scenarios`.

Both shapes use strict Zod schemas (unknown keys are rejected). Neither `scenarios` nor `items` has a default: **always omit the unused key completely** so canonical SHA-256 hashes stay identical across authored YAML and Postgres rebuilds.

### Exam ID Prefix Rules for Mock Exams

- **Architect Foundations (`ccar-f`)**: bare IDs (must not begin with a reserved non-Architect prefix such as `demof-`, `ccdvf-`, `ccarp-`, `ccdvp-`).
- **Prefixed exams** (e.g., `demo-f` uses prefix `demof-`, `ccdv-f` uses `ccdvf-`, `ccar-p` uses `ccarp-`, `ccdv-p` uses `ccdvp-`):
  - `form_id` and `stable_form_id`: `<prefix>mock-<N>` where `<N>` is a positive integer with no leading zeros (e.g., `demof-mock-1`, `demof-mock-2`).
  - `item_id`: `<prefix>q-<slug>-<NN>` where `<slug>` uses lowercase letters, digits, and single hyphens, and `<NN>` is 2+ digits (e.g., `demof-q-mock1-01`).
  - `slot_id` (when non-null): `<prefix>slot-<slug>-<NN>` (e.g., `demof-slot-mock1-01`).
  - `scenario_id` (Scenario-based mocks only): `<prefix><slug>` (e.g., `demof-scen-1`).
  - **Exempt from exam prefixing**: `slug` (URL slug), `option_id` (opaque option token), and `artifact_id` (Scenario artifact ID).

### 1. `MockExamManifestSchema` (strict)

| Field | Type & Constraints | Required | Notes |
| --- | --- | --- | --- |
| `form_id` | non-empty string | Yes | Unique across all Topic Tests and Mock Exams in the release; follows exam `mock_exam` ID rule. |
| `stable_form_id` | non-empty string | Yes | Stable cross-release form ID; unique across all forms in the release; follows exam `mock_exam` ID rule. |
| `form_kind` | literal `'mock_exam'` | Yes | Must be `'mock_exam'`. |
| `form_role` | literal `'mock'` | Yes | Must be `'mock'`. |
| `title` | non-empty string | Yes | Human-readable title (e.g., `Mock Exam 1`). |
| `slug` | `^[a-z0-9]+(?:-[a-z0-9]+)*$` | Yes | Unique across all assessment forms in the release. |
| `time_limit_seconds` | positive integer | Yes | Schema enforces positive integer; exam-aware loader/validator enforce the Exam contract's `timeLimitMinutes * 60` (`7200` seconds = 120 minutes across all four exams and `demo-f`). |
| `display_order` | integer `>= 1` | Yes | 1-based ordering across Mock Exams in the release. |
| `description` | string | No (defaults to `''`) | Shown on Mock Exam cards/index when non-empty. |
| `scenarios` | non-empty array of relative YAML file paths (e.g., `'scenarios/s1.yaml'`) or inline `MockScenarioSchema` objects | **Exactly one of `scenarios` or `items`** | **No default — omit completely on flat mocks.** Required when `contract.mockShape.scenariosEnabled === true`; rejected when `false`. |
| `items` | non-empty array of `MockExamItemSchema` objects | **Exactly one of `scenarios` or `items`** | **No default — omit completely on Scenario mocks.** Required when `contract.mockShape.scenariosEnabled === false`; rejected when `true`. Published to `form_items` with `scenario_id = NULL` and 1-based `display_order` matching array order. |

Additional loader & validator contract rules:
- Declaring **neither** `scenarios` nor `items`, or declaring **both**, fails `MockExamManifestSchema` validation.
- Within flat `items`, duplicate `item_id` values and duplicate non-null active `slot_id` values fail both `MockExamManifestSchema` and cross-release validation.
- Non-public-only reads (`publicOnly: false`) with graded forms (`mock_exams` or `topic_tests`) require a registered Exam contract (failing closed when an exam has no registered contract).

### 2. `MockScenarioSchema` & `ScenarioArtifactSchema` (Scenario-based Mock Exams only, strict)

| Field | Type & Constraints | Required | Notes |
| --- | --- | --- | --- |
| `scenario_id` | non-empty string | Yes | Unique across the release; follows exam `scenario` ID rule. |
| `archetype` | `'A1' \| 'A2' \| 'A3' \| 'A4' \| 'A5' \| 'A6'` | Yes | Canonical Scenario archetype. |
| `title` | non-empty string | Yes | Scenario heading. |
| `body_markdown` | trimmed string, length `>= 20` | Yes | Shared Scenario setup read by learners before answering its items. |
| `artifacts` | array of `ScenarioArtifactSchema` | No (defaults to `[]`) | Each artifact is strict: `{ artifact_id, title, kind, content }` where `kind` is `'markdown' \| 'json' \| 'yaml' \| 'code' \| 'log' \| 'table'` and all fields are non-empty strings. |
| `source_refs` | array of `SourceRefSchema` | No (defaults to `[]`) | Grounding doc references (`{ ref_type: 'section_key' \| 'doc_slug', ref_value, scope_constraint?: 'standard' \| 'conceptual_only' }`). |
| `display_order` | integer `>= 1` | Yes | Order of Scenarios within the Mock Exam. |
| `section_17_boundary_note` | non-empty string | No | Optional scope boundary note when an off-limits term appears intentionally as a boundary explanation. |
| `items` | non-empty array of `MockExamItemSchema` | Yes | Unique `item_id` within the Scenario and across the release. |

### 3. `MockExamItemSchema` (strict — shared by flat `items` and Scenario `items`)

| Field | Type & Constraints | Required | Notes |
| --- | --- | --- | --- |
| `item_id` | non-empty string | Yes | Immutable across releases; unique across the entire release; follows exam `item` ID rule. |
| `content_version` | integer `>= 1` | No (defaults to `1`) | Included in canonical item hash as `1` if omitted. |
| `slot_id` | non-empty string, `null`, or omitted | No (no default) | Optional/nullable on Mock Exam items. If non-null on an `active` item, must follow exam `slot` ID rule and be unique across all active items in the release. Omit or write `null` consistently because omission vs `null` changes canonical SHA-256. |
| `supersedes` | strict object | No | `{ item_id, reason: 'equivalent_refresh' \| 'objective_changed' \| 'invalid_key', confirmed_by?, confirmed_at?, notes? }`. Cannot self-supersede; `equivalent_refresh` requires both `confirmed_by` and `confirmed_at` (ISO-8601 timestamp with offset/Z); `confirmed_by` and `confirmed_at` must either both be set or both omitted. |
| `primary_task_statement_id` | valid Task Statement ID | Yes | Must exist in `syllabus.yaml` `task_statements`. |
| `secondary_task_statement_ids` | array of Task Statement IDs | No (defaults to `[]`) | Each must exist in `syllabus.yaml`, no duplicates, cannot repeat `primary_task_statement_id`. |
| `difficulty` | `'foundational' \| 'applied' \| 'architectural' \| 'easy' \| 'medium' \| 'hard'` | Yes | Prefer `'foundational'`, `'applied'`, `'architectural'` (~20% / 50% / 30% editorial target on mocks with `>= 10` items). |
| `stem_markdown` | trimmed string, length `>= 10` | Yes | Question stem. Avoid negative stems (`NOT`/`EXCEPT`/`LEAST`/`FALSE`) above 5% of items and never paraphrase any official Exam Guide sample fingerprint. |
| `source_refs` | array of `SourceRefSchema` | No (defaults to `[]`) | Each entry is strict: `{ ref_type: 'section_key' \| 'doc_slug', ref_value, scope_constraint?: 'standard' \| 'conceptual_only' }`. `section_key` **must** contain `#` (e.g., `platform/how-tool-use-works#tool-definitions`); `doc_slug` **must not** contain `#`. `scope_constraint` defaults to `'standard'`. |
| `teaching_steps` | array of 1–2 `{ lesson_id, beat_id }` objects | Recommended / Required on non-Architect active items | Each pair must be unique, point to an existing Lesson and `beat_id` in this release, and that Lesson's `task_statement_ids` **must** include this item's `primary_task_statement_id`. Missing `teaching_steps` is a blocker on non-Architect exams and in `--release-mode`. |
| `status` | `'active' \| 'retired'` | No (defaults to `'active'`) | Retired items stay in history but are excluded from active counts and active `slot_id` uniqueness. |
| `section_17_boundary_note` | non-empty string | No | Optional scope boundary note. |
| `options` | array of **exact length 4** (`GradedOptionSchema`, strict) | Yes | Each option has `option_id`, `text_markdown` (non-empty), and `distractor_flaw_type` (`null` or omitted on the correct option; **must** be one of the 6 canonical flaw tags on all 3 wrong options). |
| `answer_key` | strict `ItemAnswerKeySchema` | Yes | Server-only grading key: `correct_option_id` (must match one of `options[].option_id`), `per_option_rationales` (exact map of all 4 `option_id`s to strings of length `>= 8`), `explanation_summary` (length `>= 10`), and `grading_source_refs` (non-empty array of `SourceRefSchema`). |

**Critical QA rules for every Mock Exam item:**
- **Opaque `option_id` regex:** every `option_id` must be unique within its item (and keeping IDs distinct across items is good practice), match `/^[a-z][a-z0-9_]{5,31}$/` (lowercase letters, digits, and underscores only — **no hyphens**), have at least 6 characters after an optional `opt_` prefix (e.g., `opt_k7m2p9x4`, `opt_r3v8n5q1`, `opt_w9c4j2t6`, `opt_b6f1z8h3`), never consist of a single repeated character, never match sequential patterns (`a`, `opt_a`, `option_1`), and never contain semantic tokens (`correct`, `right`, `true`, `valid`, `best`, `answer`, `ans`, `key`, `winner`, `pass`, `good`, `wrong`, `incorrect`, `false`, `invalid`, `distractor`, `dist`, `fake`, `trap`, `bad`, `fail`, `flaw`, `miss`).
- **Graded-source gate (`GRADED_SOURCE_REF_DISALLOWED`):** every `answer_key.grading_source_refs` entry on an active item must use a `docSlug` (the part before `#` for `section_key`) present in that exam's **non-`linkOnly`** `corpusManifest`. Pages marked `linkOnly` (such as `platform/streaming` on `demo-f`) are valid in Lesson `core_source_refs` and `checked_facts.official_url`, but are **disallowed** in `answer_key.grading_source_refs`. For the `demo-f` v1.0 contract, the exact non-`linkOnly` `docSlug` set allowed in `grading_source_refs` is:
  - `exam-guide/demo-f-v1.0`
  - `agent-sdk/agent-loop`
  - `agent-sdk/overview`
  - `anthropic-research/building-effective-agents`
  - `platform/handle-tool-calls`
  - `platform/handling-stop-reasons`
  - `platform/how-tool-use-works`
  Never cite another exam's guide or an unmanifested / `linkOnly` doc slug in `grading_source_refs`.
- **Blind-guessing balance:** QA runs four deterministic text blind-guessing heuristics on shuffled Mock Exams (`longest_option`, `shortest_option`, `most_joining_punctuation`, and `fewest_absolute_words`, with tie-splitting when options tie):
  - `longest_option` / `shortest_option` compare visible character length after stripping Markdown links, bold (`**...**`), backticks, and collapsing whitespace.
  - `most_joining_punctuation` counts prose commas (excluding thousands separators), semicolons, prose colons (`word: `), em/en-dashes (excluding number ranges), spaced dashes (` - `, ` -- `), parenthetical openings `(`, and spaced ` / ` or ` + ` joiners — inline code spans, hyphenated compounds (like `top-level`), URLs, and function/permission calls (`fn(a, b)`) are excluded.
  - `fewest_absolute_words` counts whole-word absolute qualifiers (`always`, `never`, `only`, `solely`, `exclusively`, `every`, `everything`, `none`, `nothing`, `completely`, `entirely`, `totally`, `universally`, `impossible`, `unconditionally`, `guarantee`/`guarantees`/`guaranteed`, `forever`, `everywhere`, `nowhere`; hyphenated technical compounds like `read-only` are excluded).
  - On non-Architect exams, a Mock Exam blocks if any strategy scores above `ceil(itemCount * 0.30)` on the form **or** above `30%` across all Mock Exams combined (and warns on subset fixtures). Keep all 4 options parallel in visible character length (within ~1.2x of each other) so the correct option is neither consistently longest nor shortest, match joining punctuation across options, and avoid putting absolute words exclusively in distractors.
- **Near-duplicate & sample-fingerprint guards:** keep item stems and option phrasing distinct from other items in the release and distinct from every Exam Guide sample fingerprint under `<private-dir>/fingerprints/` (for example `exam-guide-v1.2-samples.{yaml,json}` for `ccar-f`, or `exam-guide-demo-f-samples.{yaml,json}` for `demo-f`).

### 4. Exact-Revision Approvals Ledger (`ApprovalsLedgerSchema`, `approvals/approvals.yaml`)

When loading with approvals required (`requireApprovals: true`, `publish`, `activate`, `open-course`), every Lesson (`lesson:<lesson_id>` or `shared_lesson:<lesson_id>`), every graded item (`item:<item_id>`), and (for Scenario-based mocks only) every Scenario (`scenario:<scenario_id>`) needs an exact-revision approval in `approvals/approvals.yaml`. Form-level `mock_exam` / `topic_test` entries are optional metadata on the ledger (Gate 2 checks per-`item`, per-`lesson`/`shared_lesson`, and—for Scenario-based mocks only—per-`scenario`). Flat Mock Exams have **zero Scenarios**, so do **not** add `scenario:` approval entries for flat mocks.

```yaml
schema_version: 1
approvals:
  - target_type: item          # 'lesson' | 'shared_lesson' | 'item' | 'scenario' | 'topic_test' | 'mock_exam' | 'guide_differences' | 'exam_words'
    target_id: demof-q-mock1-01
    content_sha256: "<64-char lowercase hex SHA-256>"
    approved_by: reviewer@example.com
    approved_at: "2026-12-29T12:00:00Z"     # ISO-8601 datetime WITH timezone offset or Z
    blind_solve_status: agreed              # optional on schema; required on items in full_course Gate 2 ('agreed' | 'disagreement' | 'not_applicable')
    blind_solver: solver@example.com        # required whenever blind_solve_status is set
    blind_solved_at: "2026-12-29T12:05:00Z" # optional on schema (recommended whenever blind_solve_status is set; ISO-8601 with offset or Z)
    blind_solve_selected_option_id: opt_k7m2p9x4 # optional on schema (recommended alongside blind_solve_status: agreed)
    adjudications: []                       # defaults to []; each record requires category, reviewer, status|resolution, reviewed_at|adjudicated_at, notes|rationale
```

`ApprovalsLedgerSchema` is strict and rejects duplicate `(target_type, target_id)` entries. An optional top-level `blind_solve_reviews:` array is also supported (`{ item_id, content_sha256?, reviewer, solved_at, selected_option_id, blind_solve_status: 'agreed' | 'disagreement', notes? }`).

#### Computing Exact `content_sha256` Hashes

Hashes are computed on the **Zod-parsed** object (after defaults are materialized) using canonical JSON serialization:
1. Recursively sort every plain object's own keys lexicographically by UTF-16 code unit (`a < b ? -1 : a > b ? 1 : 0`), omitting keys whose value is `undefined` (keep explicit `null` values!).
2. Keep array element order unchanged (never sort `options`, `items`, `source_refs`, etc.).
3. Serialize with `JSON.stringify` (no extra whitespace) and compute lowercase hex `SHA-256` over UTF-8 bytes.

**Zod defaults materialized before hashing a `MockExamItemSchema` object:**
- `content_version`: defaults to `1`
- `secondary_task_statement_ids`: defaults to `[]`
- `source_refs`: defaults to `[]`
- `status`: defaults to `'active'`
- Every `SourceRefSchema` inside `source_refs` and `answer_key.grading_source_refs`: `scope_constraint` defaults to `'standard'`
- Optional fields **without** defaults (`slot_id`, `supersedes`, `teaching_steps`, `section_17_boundary_note`, and `options[].distractor_flaw_type` if omitted) are **not added** when omitted in YAML (whereas writing `slot_id: null` or `distractor_flaw_type: null` preserves `null` in the hashed object; Postgres persists this distinction in `hash_fidelity_json` so Gate 2 rebuilds reproduce the exact hash).

**Scenario hash (`target_type: scenario`, Scenario-based mocks only):** hash the 7-field object `{ archetype, artifacts, body_markdown, display_order, scenario_id, source_refs, title }` (after materializing defaults `artifacts: []`, `source_refs: []`, and `scope_constraint: 'standard'`; exclude `items` and `section_17_boundary_note`).

**Lesson bundle hash (`target_type: lesson`):** hash `{ lesson: parsedLesson, widget_assets: sortedParsedAssets }` where `widget_assets` contains all assets referenced by `widget_asset_ids`, `quiz_asset_ids`, and quiz twins for that Lesson, sorted lexicographically by `asset_id`.

Self-contained Node snippet to compute the exact `item:<item_id>` SHA-256 from any flat Mock Exam item object (after materializing the Zod defaults above):

```js
const crypto = require('node:crypto');

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : canonicalize(v)));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      out[k] = canonicalize(v);
    }
    return out;
  }
  return value;
}

function normalizeSourceRef(ref) {
  return {
    ref_type: ref.ref_type,
    ref_value: ref.ref_value.trim(),
    scope_constraint: ref.scope_constraint ?? 'standard',
  };
}

function trimStringsForMockItem(rawItem) {
  const rationales = {};
  for (const [k, v] of Object.entries(rawItem.answer_key.per_option_rationales)) {
    rationales[k] = v.trim();
  }
  const normalized = {
    content_version: 1,
    secondary_task_statement_ids: [],
    source_refs: [],
    status: 'active',
    ...rawItem,
    item_id: rawItem.item_id.trim(),
    primary_task_statement_id: rawItem.primary_task_statement_id.trim(),
    secondary_task_statement_ids: (rawItem.secondary_task_statement_ids ?? []).map((s) => s.trim()),
    stem_markdown: rawItem.stem_markdown.trim(),
    source_refs: (rawItem.source_refs ?? []).map(normalizeSourceRef),
    options: rawItem.options.map((opt) => ({
      ...opt,
      option_id: opt.option_id.trim(),
      text_markdown: opt.text_markdown.trim(),
    })),
    answer_key: {
      correct_option_id: rawItem.answer_key.correct_option_id.trim(),
      per_option_rationales: rationales,
      explanation_summary: rawItem.answer_key.explanation_summary.trim(),
      grading_source_refs: rawItem.answer_key.grading_source_refs.map(normalizeSourceRef),
    },
  };
  if (typeof normalized.slot_id === 'string') normalized.slot_id = normalized.slot_id.trim();
  if (typeof normalized.section_17_boundary_note === 'string') {
    normalized.section_17_boundary_note = normalized.section_17_boundary_note.trim();
  }
  if (normalized.teaching_steps) {
    normalized.teaching_steps = normalized.teaching_steps.map((step) => ({
      lesson_id: step.lesson_id.trim(),
      beat_id: step.beat_id.trim(),
    }));
  }
  if (normalized.supersedes) {
    normalized.supersedes = {
      ...normalized.supersedes,
      item_id: normalized.supersedes.item_id.trim(),
      ...(typeof normalized.supersedes.confirmed_by === 'string'
        ? { confirmed_by: normalized.supersedes.confirmed_by.trim() }
        : {}),
      ...(typeof normalized.supersedes.confirmed_at === 'string'
        ? { confirmed_at: normalized.supersedes.confirmed_at.trim() }
        : {}),
      ...(typeof normalized.supersedes.notes === 'string'
        ? { notes: normalized.supersedes.notes.trim() }
        : {}),
    };
  }
  return normalized;
}

function computeMockItemSha256(rawItem) {
  const normalized = trimStringsForMockItem(rawItem);
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(normalized)), 'utf8')
    .digest('hex');
}
```

### 5. Worked Flat Mock Exam Example (`demo-f`)

In `<public-content-dir>/release-manifest.yaml`, reference the flat mock file:

```yaml
mock_exams:
  - private:mock-exams/demof-mock-1.yaml
approvals: private:approvals/approvals.yaml
```

In `<private-content-dir>/mock-exams/demof-mock-1.yaml` (note: `scenarios` is **omitted**, `time_limit_seconds` is `7200`, and `slot_id` is omitted or `null`):

```yaml
form_id: demof-mock-1
stable_form_id: demof-mock-1
form_kind: mock_exam
form_role: mock
title: Demo Foundations Mock Exam 1
slug: demo-mock-1
time_limit_seconds: 7200
display_order: 1
description: Full-length timed flat mock exam for Demo Foundations.
items:
  - item_id: demof-q-mock1-01
    content_version: 1
    primary_task_statement_id: demof-ts-1
    secondary_task_statement_ids: []
    difficulty: applied
    stem_markdown: >-
      A service sends steady policy instructions alongside untrusted customer requests to the
      Messages API. Where should the steady instructions be placed in the request payload?
    source_refs:
      - ref_type: section_key
        ref_value: exam-guide/demo-f-v1.0#overview
        scope_constraint: standard
    teaching_steps:
      - lesson_id: demof-lesson-1
        beat_id: step_1_core
    status: active
    options:
      - option_id: opt_k7m2p9x4
        text_markdown: Place the steady instructions in the top-level system parameter outside messages.
        distractor_flaw_type: null
      - option_id: opt_r3v8n5q1
        text_markdown: Append the steady instructions to each user message inside the messages array.
        distractor_flaw_type: wrong_scope_or_precedence
      - option_id: opt_w9c4j2t6
        text_markdown: Transmit the steady instructions inside a custom HTTP header named X-Policy.
        distractor_flaw_type: invented_or_misnamed_mechanic
      - option_id: opt_b6f1z8h3
        text_markdown: Provision an external queue service to rewrite prompts before every API call.
        distractor_flaw_type: over_engineering
    answer_key:
      correct_option_id: opt_k7m2p9x4
      per_option_rationales:
        opt_k7m2p9x4: The top-level system parameter keeps steady policy separate from user turns.
        opt_r3v8n5q1: Mixing steady policy into user turns blurs trust boundaries and repeats instructions.
        opt_w9c4j2t6: The Messages API does not read steady prompt instructions from custom HTTP headers.
        opt_b6f1z8h3: Adding an external prompt-rewriting queue over-engineers a built-in API parameter.
      explanation_summary: Keep steady application instructions in the top-level system parameter rather than mixing them into user messages.
      grading_source_refs:
        - ref_type: section_key
          ref_value: exam-guide/demo-f-v1.0#overview
          scope_constraint: standard
```

### 6. Worked Scenario-Based Mock Exam Manifest Example (`ccar-f`)

In `<private-content-dir>/mock-exams/mock-1/manifest.yaml` (note: `items` is **omitted**):

```yaml
form_id: mock-exam-1
stable_form_id: mock-exam-1
form_kind: mock_exam
form_role: mock
title: Mock Exam 1
slug: mock-exam-1
time_limit_seconds: 7200
display_order: 1
description: Timed 60-question Scenario-based practice exam.
scenarios:
  - scenarios/s1.yaml
```

Each referenced `scenarios/s1.yaml` matches `MockScenarioSchema` (`scenario_id`, `archetype`, `title`, `body_markdown`, `artifacts`, `source_refs`, `display_order`, and `items` containing `MockExamItemSchema` entries) and requires a `scenario:<scenario_id>` entry plus per-item `item:<item_id>` entries in `approvals/approvals.yaml`.

## Key Invariants

1. **Canonical Hashing (`src/lib/content/hash.ts`):**
   - `computeLessonBundleSha256(lesson, referencedAssets)` hashes the canonical Lesson blueprint **and** all referenced widget assets sorted by `asset_id`. Editing either the Lesson or any widget asset invalidates stale approvals.
   - `computeItemContentSha256(item)` hashes the full canonical graded item including stem, options, flaw types, `slot_id`, `supersedes`, and server-only `answer_key`.
   - `computeReleaseManifestHash(...)` produces the append-only release fingerprint stored on `content_releases(id, manifest_hash)`.
2. **Opaque Non-Hinting `option_id`s:**
   - Every graded option (and ConceptCheck option) must use a 6–32 character opaque identifier (e.g. `opt_k7m2p9x4`). Sequential (`a`, `opt_a`, `option_1`) and semantic (`correct`, `answer`, `wrong`, `distractor`) IDs are rejected at schema validation time.
3. **Six Canonical Distractor `flaw_type` Tags:**
   - Correct option: `distractor_flaw_type: null`.
   - All 3 wrong options must declare one of:
     - `probabilistic_vs_deterministic`
     - `over_engineering`
     - `invented_or_misnamed_mechanic`
     - `wrong_scope_or_precedence`
     - `broken_error_or_escalation_handling`
     - `context_sla_or_isolation_mismatch`
   - Public projections strictly omit `item_keys`, `correct_option_id`, per-option rationales, `explanation_summary`, `distractor_flaw_type`, and grading source refs.
4. **Stable `slot_id` & `supersedes` (`ADR-0003` / `ADR-0004`):**
   - Every **Topic Test** item requires a stable `slot_id`.
   - Semantic replacements allocate a new immutable `item_id` with `supersedes: { item_id, reason }`. `equivalent_refresh` requires explicit human reviewer `confirmed_by` and `confirmed_at`.
5. **Release CLI (`pnpm content:cli`):**
   - `publish`, `activate`, `rollback`, and `status` require direct unpooled Postgres (`DATABASE_URL_UNPOOLED` or `--database-url`, never pooled `DATABASE_URL`).
   - Outside Vitest, `publish` and `activate` default strictly to `--release-profile full_course`, which enforces the Exam contract's canonical Exam Guide sample fingerprints gate (e.g., 12 fingerprints in `exam-guide-v1.2-samples.{yaml,json}` for `ccar-f`, or 3 in `exam-guide-demo-f-samples.{yaml,json}` for `demo-f`; `release-manifest.yaml` does not embed a `fingerprints:` entry): on `publish`, fingerprints are loaded from `--fingerprints-file <path>` or auto-discovered under `<private-dir>/fingerprints/` when `--private-dir` is provided; on `activate`, `--fingerprints-file <path>` is optional (when omitted, the CLI re-verifies the immutable fingerprint binding persisted in Neon at publish time; when supplied, it additionally verifies the file matches that persisted binding with `--private-dir` bounding path containment). Use `--release-profile fixture_slice` (or `--allow-partial-fixture`, which does not enforce the fingerprints gate) only for non-production fixture smoke tests.
   - `validate --public-dir <dir> [--private-dir <dir>] [--fingerprints-file <path>] [--release-mode] [--public-only] [--safe-aggregate-only] [--private-diagnostics-out <path>] [--json | --markdown] [--out-json <path>] [--out-md <path>]` (`--dir` is accepted as an alias for `--public-dir`).
   - `publish --public-dir <dir> [--private-dir <dir>] [--fingerprints-file <path>] --release-id <id> --namespace <ns> [--actor <name>] [--release-profile full_course|fixture_slice | --allow-partial-fixture] [--safe-aggregate-only] [--skip-latency-gate] [--database-url <url>]` (`--dir` is accepted as an alias for `--public-dir`; in `full_course` mode, `--fingerprints-file` may be omitted when `<private-dir>/fingerprints/exam-guide-v1.2-samples.{yaml,json}` is auto-discovered).
   - `activate --release-id <id> --namespace <ns> [--private-dir <dir>] [--fingerprints-file <path>] [--actor <name>] [--reason <text>] [--release-profile full_course|fixture_slice | --allow-partial-fixture] [--safe-aggregate-only] [--skip-latency-gate] [--database-url <url>]` (validates the persisted Neon release and its persisted 12-fingerprint binding in `full_course` mode; when `--fingerprints-file` is supplied, additionally verifies it matches that binding with `--private-dir` bounding path containment; does not read `--public-dir`).
   - `rollback [--to-release-id <id> --namespace <ns>] [--actor <name>] [--reason <text>] [--database-url <url>]`
   - `status [--database-url <url>]`
