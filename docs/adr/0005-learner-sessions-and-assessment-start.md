# Resume the saved Lesson and start assessments only after Tutor turns stop

> **Amended in v2 ([Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56); see [What a release changes](#what-a-release-changes)):** Replaced v1's rule that pinned unfinished **Lesson** sessions to their starting content release forever. An unfinished **Lesson** now moves to the active content release when reopened, keeping its current **Teaching beat**, chat history, and unchanged widget edits; completed **Lessons** and **Debriefs** stay pinned to their original release.

A learner can change devices, lose a connection or sign in again after a **Course** update. The WorkOS user ID identifies the learner. Neon keeps a separate history for each **Lesson** session and each submitted attempt's **Debrief**.

## Why save checkpoints

A stream can end between a widget action and the **Tutor** reply. Replaying both can advance a simulation twice. Save the action result and its widget revision together, then associate at most one logical **Tutor** turn with that submission. A retry can finish the missing reply from committed history. This keeps Stop useful and avoids storing a live stream for every session.

## What a release changes

_Replaces v1's rule that pinned every **Lesson** session to its starting release forever (see [Introspect v2, #56](https://github.com/SiddharthMuramkar/introspect/issues/56))._ In v1, pinning prevented mid-exercise drafts from breaking across content updates, but meant anyone who had already opened a **Lesson** never saw updated text or widgets.

In v2, reopening an unfinished **Lesson** moves the session to the active content release while keeping its current **Teaching beat** and committed chat history. For each open **Interactive Widget**, if its authored content is unchanged in the new release, the learner's saved edits stay intact; if its authored content changed, that widget opens fresh so stale drafts never invalidate updated widgets (and per [ADR-0008](./0008-server-opened-widgets-and-tutor-tool-scope.md), reopening an unchanged open widget never overwrites learner work).

Completed **Lessons** and **Debriefs** stay pinned to their original release, restoring their saved **Stage**, committed messages, and saved source excerpts so historical transcripts stay accurate even after an older content release or Pinecone namespace retires. Each new **Tutor** turn reads the active content and corpus pair once for fresh lookups, as defined in [ADR-0004](./0004-git-authored-content-and-pinned-assessment-revisions.md). A new **Lesson** session starts on the current release.

## When an assessment can start

A check in one browser tab can race a **Tutor** request from another device. Serialize turn admission and assessment start on the same learner row. If any **Tutor** turn is active, offer Wait or Stop. Start the attempt and its clock only after the server confirms that all turns ended or were cancelled. Expiring leases and a generation check prevent a stalled worker from committing late results. Hold database locks only for short state transitions.

## Environment boundary

Apply ADR-0002's single Document Index design once per environment. Separate Pinecone projects isolate Preview and Production because Builder keys grant access across a project. Document updates within an environment still use the atomic Neon release pointer. [Pinecone key permissions](https://docs.pinecone.io/admin/projects/manage-api-keys)

**Launch waiver ([#50#issuecomment-8025810771](https://github.com/SiddharthMuramkar/introspect/issues/50#issuecomment-8025810771)):** For v1 launch, the project owner approved sharing the Staging Pinecone project/index (`introspect-cca-f`, release `cca-f-knowledge-v1-2-rc-57a5896`) and Staging LithosAI key with Production while keeping WorkOS, Neon, cookie secret, and cron secret strictly isolated. Because `pinecone_ru_usage` is tracked per Neon database, combined Staging + Production RU consumption is monitored operationally against published Pinecone limits (see [Production runbook](../production.md)).

[Design Neon data model, session resume, WorkOS auth, and Vercel deployment topology](https://github.com/SiddharthMuramkar/introspect/issues/14) defines the schema, identity flow and deployment contract.
