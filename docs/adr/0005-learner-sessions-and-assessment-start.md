# Resume the saved Lesson and start assessments only after Tutor turns stop

A learner can change devices, lose a connection or sign in again after a **Course** update. The WorkOS user ID identifies the learner. Neon keeps a separate history for each **Lesson** session and each submitted attempt's **Debrief**.

## Why save checkpoints

A stream can end between a widget action and the **Tutor** reply. Replaying both can advance a simulation twice. Save the action result and its widget revision together, then associate at most one logical **Tutor** turn with that submission. A retry can finish the missing reply from committed history. This keeps Stop useful and avoids storing a live stream for every session.

## What a release changes

Pin the **Lesson** blueprint and assets when the learner starts. Replacing them mid-exercise could make a saved draft invalid. Restore the saved **Stage**, drafts, committed messages and numbered source excerpts together. Each new turn reads the active content and corpus pair once for fresh lookups, as defined in ADR-0004. A new **Lesson** session starts on the current release. The same distinction keeps an old **Debrief** accurate after its source namespace retires.

## When an assessment can start

A check in one browser tab can race a **Tutor** request from another device. Serialize turn admission and assessment start on the same learner row. If any **Tutor** turn is active, offer Wait or Stop. Start the attempt and its clock only after the server confirms that all turns ended or were cancelled. Expiring leases and a generation check prevent a stalled worker from committing late results. Hold database locks only for short state transitions.

## Environment boundary

Apply ADR-0002's single Document Index design once per environment. Separate Pinecone projects isolate Preview and Production because Builder keys grant access across a project. Document updates within an environment still use the atomic Neon release pointer. [Pinecone key permissions](https://docs.pinecone.io/admin/projects/manage-api-keys)

**Launch waiver ([#50#issuecomment-8025810771](https://github.com/SiddharthMuramkar/introspect/issues/50#issuecomment-8025810771)):** For v1 launch, the project owner approved sharing the Staging Pinecone project/index (`introspect-cca-f`, release `cca-f-knowledge-v1-2-rc-57a5896`) and Staging LithosAI key with Production while keeping WorkOS, Neon, cookie secret, and cron secret strictly isolated. Because `pinecone_ru_usage` is tracked per Neon database, combined Staging + Production RU consumption is monitored operationally against published Pinecone limits (see [Production runbook](../production.md)).

[Design Neon data model, session resume, WorkOS auth, and Vercel deployment topology](https://github.com/SiddharthMuramkar/introspect/issues/14) defines the schema, identity flow and deployment contract.
