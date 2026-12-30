# Four-Exam Architecture: Codes, Contracts, Study Order, Hidden Courses, and Chosen Exam

Introclaude expands from one **Exam** (Architect Foundations) to Anthropic's four Claude certification **Exams** — one **Course** per **Exam** — under [#200](https://github.com/SiddharthMuramkar/introspect/issues/200) and [#202](https://github.com/SiddharthMuramkar/introspect/issues/202). This record captures the six cross-cutting architectural decisions that govern the four-exam platform and amends [ADR-0001](./0001-a2ui-typed-tools-and-exam-boundary.md) through [ADR-0005](./0005-learner-sessions-and-assessment-start.md) (see the dated `Amended by` section appended to each). [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md) through [ADR-0009](./0009-tutor-tier-and-effort-by-turn-kind.md) remain unchanged: site-wide **Tutor** spend limits stay at $10/day, $200/month, and $1/day for guests.

## Decisions

### 1. Fixed versionless Exam codes and legacy aliases

Each **Exam** is identified by a fixed, versionless canonical code:

- `ccar-f` — Claude Certified Architect – Foundations (CCAR-F v1.2)
- `ccdv-f` — Claude Certified Developer – Foundations (CCDV-F v1.1)
- `ccar-p` — Claude Certified Architect – Professional (CCAR-P v1.1)
- `ccdv-p` — Claude Certified Developer – Professional (CCDV-P v1.0)

Legacy identifiers (`CCA-F`, `CCAR-F`, `ccar-f-v1.2`) map explicitly to `ccar-f`. Any unknown **Exam** code throws an error rather than silently defaulting to Architect Foundations.

### 2. Non-colliding ID prefixes and widget surface key cap

- **Architect Foundations (`ccar-f`):** keeps unprefixed IDs so existing Lessons, assets, Topic Tests, Mock Exams, URLs, content hashes, and learner progress remain completely unchanged.
- **Other three Exams:** every new **Exam** prefixes its authored IDs with its exam prefix — `ccdvf-` (Developer – Foundations), `ccarp-` (Architect – Professional), and `ccdvp-` (Developer – Professional) — so IDs never collide across **Courses** or **Shared Lessons**.
- **Surface key length cap:** computed **Interactive Widget** surface keys are capped at **60 characters** so prefixed IDs remain within A2UI and persistence identifier limits.

### 3. Server-only versioned Exam contracts

Each **Exam**'s structural rules — completeness counts, **Exam Domain** weights, allowed question formats (such as **Multiple-Response Questions**), official documentation allowlists, out-of-scope rules, and exam-word sets — live in server-only versioned contracts keyed by `(exam_code, guide_version)`, stored outside authored content hashes (`content_sha256`).

Server-only isolation is enforced by a static browser import-graph guard test rather than Next.js's `server-only` package, because `server-only` throws when imported from standalone CLI scripts executed under `tsx` (such as `pnpm content:cli`).

### 4. Optional Topic Study Order (`topic_study_order`)

A **Course** syllabus may declare an optional `topic_study_order` listing every **Topic** in the **Course**, stored in **Course** release metadata ([ADR-0004](./0004-git-authored-content-and-pinned-assessment-revisions.md)). When present, **Study Order** governs the first **Lesson**, next **Lesson**, `Lesson n of N`, due **Topic Tests**, and tie-breaking while **Exam Domains** and **Topics** remain in official guide order on screen (`Topic n of N` appears on the **Topic** line only when **Study Order** differs from **Exam Domain** order; never shown otherwise).

### 5. Hidden Courses and single server visibility module

A published **Course** whose `active_release.live_since` is empty is a **Hidden Course**. Only accounts with `learners.can_open_hidden_courses = true` (granted by an authorized release identity) can open it.

All routes, API handlers, **Tutor** endpoints, **Daily Questions**, and **Course** pickers check visibility through one server visibility module so visitors and ordinary accounts see zero trace that a **Hidden Course** exists. Existing in-progress attempts remain finishable and abandonable even if preview access changes, ensuring no learner is trapped behind an uncloseable assessment lock.

### 6. Chosen Exam persistence, strict writer boundaries, and exam-preserving URLs

- **Persistence:** a signed-in learner's **Chosen Exam** lives in `learners.chosen_exam_id`, and a visitor's lives in the `introspect-exam` cookie.
- **Strict writer boundaries:** only the home page, the account menu, or an empty new account's first sign-in (transferring the visitor cookie or return-address **Exam** before guest progress transfers, per [ADR-0005](./0005-learner-sessions-and-assessment-start.md)) writes **Chosen Exam**. Opening links while signed in never overwrites `chosen_exam_id`.
- **Exam-preserving URLs:** once two or more **Courses** are open, URL builders carry the explicit **Exam** parameter so links open in the intended **Exam** context without mutating the learner's **Chosen Exam**; when only Architect Foundations is open, existing single-exam URLs remain unchanged.

## Considered Options

- **Embedding blueprint versions in Exam codes (e.g., `ccar-f-v1.2`) everywhere:** Couples URLs, database foreign keys, and learner `chosen_exam_id` preferences to every minor guide refresh instead of keeping stable versionless **Exam** codes paired with `(exam_code, guide_version)` contracts.
- **Prefixing Architect Foundations IDs retroactively (`ccarf-`):** Would churn all 38 existing Lessons, 237 widget assets, 402 graded items, content hashes, bookmarks, and live learner progress for zero benefit over reserving unprefixed IDs for `ccar-f` and prefixing the three new **Exams**.
- **Using Next.js `server-only` to guard Exam contracts:** Blocks `tsx`-executed CLI tools (`pnpm content:cli`, validation, publishing) that share the same contract module; a static browser import-graph guard test enforces the client bundle boundary without breaking CLI execution.
- **Reordering Exam Domains and Topics visually when `topic_study_order` is set:** Breaks alignment with Anthropic's official exam guides and domain weight tables; keeping guide order on screen while letting **Study Order** drive recommendation progression preserves both official structure and optimal study flow.
- **Scattering `live_since` / preview checks across individual pages or overwriting `chosen_exam_id` on navigation:** Risks leaking **Hidden Course** existence in secondary endpoints (such as **Daily Questions**, search, or error messages) and causes clicking a link to another **Exam** to hijack a learner's home **Course**.

## Consequences

- Code, database schemas, and tickets use **Task Statement** uniformly across all four **Exams** (never bare `skill`, which collides with Claude Code skills), while learner-facing UI displays `Exam objective 1.1` for Architect Foundations and `exam skill` with the guide's skill name and `learner_label` for the other three **Exams**.
- Architect Foundations (`ccar-f`) remains permanently on row 1 of active releases with unprefixed IDs, zero churn to its authored Lesson/widget hashes, and uninterrupted progress for learners halfway through the **Course**.
- Adding each subsequent **Exam** reuses the same contract-driven validator, publisher, visibility guard, per-**Exam** Pinecone namespace, **Mastery**, **Fix Round**, and **Daily Questions** infrastructure without duplicating app logic.
- [ADR-0006](./0006-typescript-nextjs-ai-sdk-v7-and-locked-base-max-inference.md) through [ADR-0009](./0009-tutor-tier-and-effort-by-turn-kind.md) stay untouched; **Tutor** spend limits remain site-wide ($10/day, $200/month, and $1/day for guests) and are monitored in later launch issues.
