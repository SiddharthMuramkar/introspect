# Introspect Content Releases & YAML Authoring Contracts

All **Course** content (**Exam Domains**, **Task Statements**, **Topics**, **Lessons**, authored A2UI **Interactive Widget** assets) and graded assessments (**Topic Tests**, **Mock Exams**, **Scenarios**, items, and server-only answer keys) are authored as typed YAML and published idempotently to Neon Postgres via `pnpm content:cli` (`ADR-0004`).

> Graded **Topic Tests**, **Mock Exams**, and exact-revision `approvals.yaml` for production releases live in the private graded-content repository (`content-private/`, gitignored) and are merged at publish time via `--private-dir`. Public fixtures under `content/fixtures/milestone-1/` exist for automated contract and Release CLI integration testing only.

## Directory Contract

```text
<content-dir>/
├── release-manifest.yaml      # Release inventory + pinecone_namespace
├── syllabus.yaml              # Course, Exam Domains, Task Statements, Topics, §17 rules
├── lessons/*.yaml             # Lesson blueprints (teaching beats, official source_refs, widget_asset_ids)
├── assets/*.yaml              # Referenced Interactive Widget assets (simulation_lab, config_inspector, etc.)
├── topic-tests/*.yaml         # Graded Topic Tests (or in --private-dir)
├── mock-exams/<id>/
│   ├── manifest.yaml          # 120-min (7200s) Mock Exam manifest (or in --private-dir)
│   └── scenarios/*.yaml       # Ordered Scenarios (archetype A1–A6) + items (or in --private-dir)
└── approvals.yaml             # Exact-revision content_sha256 ledger + adjudications (or in --private-dir)
```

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
   - Requires direct unpooled Postgres (`DATABASE_URL_UNPOOLED` or `--database-url`, never pooled `DATABASE_URL`).
   - `publish --dir <dir> [--private-dir <dir>] --release-id <id> --namespace <ns> [--actor <name>]`
   - `activate --release-id <id> --namespace <ns> [--actor <name>] [--reason <text>]`
   - `rollback [--to-release-id <id> --namespace <ns>] [--actor <name>] [--reason <text>]`
   - `status`
