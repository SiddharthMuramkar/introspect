# Resume the saved Lesson and start assessments only after Tutor turns stop

> **Amended in v2 ([Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56); see [What a release changes](#what-a-release-changes) and [Guest Lesson 1.1.1 identity and transfer](#guest-lesson-111-identity-and-transfer)):**
> - Replaced v1's rule that pinned unfinished **Lesson** sessions to their starting content release forever. An unfinished **Lesson** now moves to the active content release when reopened, keeping its current **Teaching beat**, chat history, and unchanged widget edits; completed **Lessons** and **Debriefs** stay pinned to their original release.
> - Added temporary guest learner sessions for **Lesson** 1.1.1 (`topic-1-1-lesson-1`) using an HMAC-SHA-256 cookie (`introspect-guest-session`), synthetic `guest:<uuid>` `learners` rows with 7-day retention, and atomic progress transfer on WorkOS sign-in or sign-up.

A learner can change devices, lose a connection or sign in again after a **Course** update. The WorkOS user ID identifies a signed-in learner; in v2, an unauthenticated visitor opening **Lesson** 1.1.1 receives a temporary guest learner record (see [Guest Lesson 1.1.1 identity and transfer](#guest-lesson-111-identity-and-transfer)). Neon keeps a separate history for each **Lesson** session and each submitted attempt's **Debrief**.

## Why save checkpoints

A stream can end between a widget action and the **Tutor** reply. Replaying both can advance a simulation twice. Save the action result and its widget revision together, then associate at most one logical **Tutor** turn with that submission. A retry can finish the missing reply from committed history. Under [#146](https://github.com/SiddharthMuramkar/introspect/issues/146), a stopped reply keeps its text, and a running one is saved as it grows so reloading, leaving the page, or changing Steps never discards what the learner was reading. When a running reply is stopped by starting an active assessment, its saved text stays hidden from the browser until the assessment ends.

## What a release changes

_Replaces v1's rule that pinned every **Lesson** session to its starting release forever (see [Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56))._ In v1, pinning prevented mid-exercise drafts from breaking across content updates, but meant anyone who had already opened a **Lesson** never saw updated text or widgets.

In v2, reopening an unfinished **Lesson** moves the session to the active content release while keeping its current **Teaching beat** and committed chat history. For each open **Interactive Widget**, if its authored content is unchanged in the new release, the learner's saved edits stay intact; if its authored content changed, that widget opens fresh so stale drafts never invalidate updated widgets (and per [ADR-0008](./0008-server-opened-widgets-and-tutor-tool-scope.md), reopening an unchanged open widget never overwrites learner work).

Completed **Lessons** and **Debriefs** stay pinned to their original release, restoring their saved **Stage**, committed messages, and saved source excerpts so historical transcripts stay accurate even after an older content release or Pinecone namespace retires. Each new **Tutor** turn reads the active content and corpus pair once for fresh lookups, as defined in [ADR-0004](./0004-git-authored-content-and-pinned-assessment-revisions.md). A new **Lesson** session starts on the current release.

## Guest Lesson 1.1.1 identity and transfer

In v2, unauthenticated visitors opening **Lesson** 1.1.1 (`topic-1-1-lesson-1`) can try the full **Lesson** experience without creating a WorkOS account first. The server provisions a temporary row in `learners` (`is_guest = TRUE`, synthetic `workos_user_id = 'guest:<uuid>'`, 7-day `guest_expires_at`) and issues a signed HMAC-SHA-256 `httpOnly` cookie (`introspect-guest-session`).

- **Guest rate and spend guards:** Creation is limited to 10 new guests per salted-hash IP per UTC day (`guest_ip_creations`, storing only HMAC-SHA-256 digests, never raw IPs). Guest **Tutor** usage is capped at 5 lifetime logical messages per guest and a USD 1 UTC-day aggregate guest spend pool inside the USD 10 UTC-day platform cap. Expired guest rows are pruned by the daily cleanup cron. Note that `AUTH_SIGN_UP_ENABLED` gates WorkOS account creation only; guest access to **Lesson** 1.1.1 remains open on public deployments under these guest caps.
- **Atomic transfer on sign-in or sign-up:** When a guest authenticates with WorkOS, `transferGuestProgressToLearner` locks both learner rows in deterministic UUID order and atomically transfers the guest's **Lesson** 1.1.1 progress, **Lesson** session, chat history, citations, **Interactive Widget** surfaces/edits, and submissions to the signed-in learner (or preserves the signed-in account's existing **Lesson** 1.1.1 progress if it already has one), then deletes the guest row. Existing `spend_reservations` rows remain with `learner_id = NULL` and `is_guest = TRUE` (`ON DELETE SET NULL`) so guest spend stays counted against daily caps without reducing the signed-in account's rolling 24-hour quota.

## When an assessment can start

A check in one browser tab can race a **Tutor** request from another device. Serialize turn admission and assessment start on the same learner row. If any **Tutor** turn is active, offer Wait or Stop. Start the attempt and its clock only after the server confirms that all turns ended or were cancelled. Expiring leases and a generation check prevent a stalled worker from committing late results. Hold database locks only for short state transitions.

## Environment boundary

Apply ADR-0002's single Document Index design once per environment. Separate Pinecone projects isolate Preview and Production because Builder keys grant access across a project. Document updates within an environment still use the atomic Neon release pointer. [Pinecone key permissions](https://docs.pinecone.io/admin/projects/manage-api-keys)

**Launch waiver ([#50#issuecomment-8025810771](https://github.com/SiddharthMuramkar/introspect/issues/50#issuecomment-8025810771)):** For v1 launch, the project owner approved sharing the Staging Pinecone project/index (`introspect-cca-f`, release `cca-f-knowledge-v1-2-rc-57a5896`) and Staging LithosAI key with Production while keeping WorkOS, Neon, cookie secret, and cron secret strictly isolated. Because `pinecone_ru_usage` is tracked per Neon database, combined Staging + Production RU consumption is monitored operationally against published Pinecone limits (see [Production runbook](../production.md)).

[Design Neon data model, session resume, WorkOS auth, and Vercel deployment topology](https://github.com/SiddharthMuramkar/introspect/issues/14) defines the schema, identity flow and deployment contract.

## Amended by [ADR-0010](./0010-four-exam-architecture.md) (2026-12-30, [#200](https://github.com/SiddharthMuramkar/introspect/issues/200) / [#202](https://github.com/SiddharthMuramkar/introspect/issues/202))

- Unfinished or new **Shared Lessons** load Step text, **Interactive Widgets**, and **Lesson Quiz** from their **Home Course**'s live release (falling back to a live pinned release or the address **Exam**'s release only if the **Home Course** is not live or lacks the **Lesson**) while surroundings, exam-specific sentences, facts, sources, and **Tutor** scope come from the address **Exam**'s live release; finished **Lessons** keep their pinned release.
- Per-**Exam** `"Continue"` recency lives in `worked_by_exam` (Architect Foundations keeps `last_worked_at`).
- At sign-in, the visitor cookie (`introspect-exam`) or return-address **Exam** transfers to an empty new account before guest progress transfers.
- **Tutor** `turns` record `exam_id`, and shared chats in two or more open **Courses** add one exam-naming instruction line.
- **Daily Questions** and `"Skip today"` are separate per **Exam**.
- **Lesson** 1.1.1 (`topic-1-1-lesson-1`) remains the sole guest **Lesson**, and one active assessment still locks the **Tutor** across all **Exams**.
