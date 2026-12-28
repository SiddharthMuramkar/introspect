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
├── mock-exams/mock-1..4/
│   ├── manifest.yaml                  # 120-min (7200s) Mock Exam manifest (private:mock-exams/...)
│   └── scenarios/*.yaml               # Ordered Scenarios (archetype A1–A6) + items
├── approvals/approvals.yaml           # Exact-revision content_sha256 ledger + adjudications (private:approvals/approvals.yaml)
└── fingerprints/
    └── exam-guide-v1.2-samples.{yaml,json}  # 12 canonical Exam Guide v1.2 sample fingerprints (passed via --fingerprints-file)
```

In v2, every **Lesson** YAML requires:
- `teaching_beats`: each **Teaching beat** requires `asset_ids` of exact length `1` (one **Interactive Widget** asset per beat) and a `learner` block (`title`, `explain`, `try_it`, `opener`, and `starters` of exact length `3`).
- Optional, for the **Tutor** only: `pinned_source_refs`, `excluded_source_refs` (section keys, `slug#section`) and `another_way_simulators` on a beat, and up to three `checked_facts` (`id`, `wrong_belief`, `fact`, `sources`, `official_url`, `steps`) at the end of the Lesson. Leave an unused field out; an empty list is refused. A pinned section always comes with the Step and an excluded one never; publishing chooses the rest (see [ADR-0002](../docs/adr/0002-official-only-pinecone-document-index.md#sources-per-step)).
- `quiz_asset_ids`: exact length `3` (the three ungraded **Concept Check** assets forming the **Lesson Quiz**).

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
   - Outside Vitest, `publish` and `activate` default strictly to `--release-profile full_course`, which enforces the 12 canonical Exam Guide v1.2 sample fingerprints gate (`release-manifest.yaml` does not embed a `fingerprints:` entry): on `publish`, fingerprints are loaded from `--fingerprints-file <path>` or auto-discovered at `<private-dir>/fingerprints/exam-guide-v1.2-samples.{yaml,json}` when `--private-dir` is provided; on `activate`, `--fingerprints-file <path>` is optional (when omitted, the CLI re-verifies the immutable 12-fingerprint binding persisted in Neon at publish time; when supplied, it additionally verifies the file matches that persisted binding with `--private-dir` bounding path containment). Use `--release-profile fixture_slice` (or `--allow-partial-fixture`, which does not enforce the fingerprints gate) only for non-production fixture smoke tests.
   - `validate --public-dir <dir> [--private-dir <dir>] [--fingerprints-file <path>] [--release-mode] [--public-only] [--safe-aggregate-only] [--private-diagnostics-out <path>] [--json | --markdown] [--out-json <path>] [--out-md <path>]` (`--dir` is accepted as an alias for `--public-dir`).
   - `publish --public-dir <dir> [--private-dir <dir>] [--fingerprints-file <path>] --release-id <id> --namespace <ns> [--actor <name>] [--release-profile full_course|fixture_slice | --allow-partial-fixture] [--safe-aggregate-only] [--skip-latency-gate] [--database-url <url>]` (`--dir` is accepted as an alias for `--public-dir`; in `full_course` mode, `--fingerprints-file` may be omitted when `<private-dir>/fingerprints/exam-guide-v1.2-samples.{yaml,json}` is auto-discovered).
   - `activate --release-id <id> --namespace <ns> [--private-dir <dir>] [--fingerprints-file <path>] [--actor <name>] [--reason <text>] [--release-profile full_course|fixture_slice | --allow-partial-fixture] [--safe-aggregate-only] [--skip-latency-gate] [--database-url <url>]` (validates the persisted Neon release and its persisted 12-fingerprint binding in `full_course` mode; when `--fingerprints-file` is supplied, additionally verifies it matches that binding with `--private-dir` bounding path containment; does not read `--public-dir`).
   - `rollback [--to-release-id <id> --namespace <ns>] [--actor <name>] [--reason <text>] [--database-url <url>]`
   - `status [--database-url <url>]`
