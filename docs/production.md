# Introspect Production runbook

Production serves `https://introclaude.online` (`https://introspect-psi.vercel.app` is an alias of the same deployment) from `main` in the existing Vercel `introspect` project. It uses Node.js Fluid Compute in `iad1` with a 150-second function ceiling. Leave the project's other domains and [Staging](staging.md) settings alone. [Issue #50](https://github.com/SiddharthMuramkar/introspect/issues/50) defines the launch gates. [Issue #49](https://github.com/SiddharthMuramkar/introspect/issues/49) must be closed with passing Staging evidence before completing them.

Public sign-up and Google sign-in are both **on** in Production, with email/password sign-in and email verification. The callback is `https://introclaude.online/callback`, logout is `https://introclaude.online/`, and the allowed web origin is `https://introclaude.online`. Each list contains exactly that one value. Verify these settings again before deploying. The rest of this runbook describes steps and required evidence.

## Sign-in

WorkOS stays the account system. The app serves its own pages and calls the WorkOS API from the server: `/sign-in`, `/sign-up` (`/sign-in?mode=sign-up` redirects there), `/verify-email`, `/forgot-password` and `/reset-password`.

- Forms post to server actions, which refuse a foreign or missing `Origin`. The learner row is saved before the session.
- A sign-in that needs email verification keeps WorkOS's pending token in a 10-minute httpOnly cookie, then asks for the code on `/verify-email`.
- "Continue with Google" goes through `/sign-in/google` and returns to the existing `/callback`. A request on another host moves to `APP_ORIGIN` first. Browser callback failures return to `/sign-in` with a message; other requests get JSON and a status code.
- The reset request gives the same answer whether or not the account exists.

### Sign-up switch

`AUTH_SIGN_UP_ENABLED` controls whether the app creates accounts, by password or by first-time Google sign-in. Only the exact value `true` opens sign-up. Unset means closed. WorkOS's **Allow sign-up** setting does not replace it, because the app creates users with the API key.

- While closed, a Google identity created in WorkOS within the last 10 minutes and without a learner row is refused and marked `introspect_sign_up_refused` in its WorkOS user metadata. The mark keeps refusing it until sign-up opens. Wait 10 minutes before the first Google sign-in of an account you create by hand.
- `AUTH_SIGN_UP_ENABLED` gates **account creation only**; unauthenticated guest access to **Lesson** 1.1.1 (`topic-1-1-lesson-1`) remains open on public deployments (bounded by the 5-message lifetime guest **Tutor** cap, 10 new guests per IP per UTC day, and the USD 1 UTC-day aggregate guest spend pool).
- Vercel **Production** must have `AUTH_SIGN_UP_ENABLED=true` before this flow is deployed, or sign-up closes.
- [Staging](staging.md) leaves it unset, so sign-up stays closed there.
- A change applies from the next deployment.

### Password reset URL (required, not set yet)

Before relying on password reset, set the password reset URL in WorkOS Production to `https://introclaude.online/reset-password` and read it back. Until then, reset emails open the WorkOS-hosted page.

## Prepare Production with signup closed

1. Read back the `introspect` project’s **Production** AuthKit settings and set **Allow sign-up** off if needed, and leave `AUTH_SIGN_UP_ENABLED` unset. Check password sign-in, email verification, the social providers, and the three URI lists. Create the two agreed plus-address accounts directly in WorkOS Production. Store generated test passwords in the protected operator secret store. Send no invitations.
2. Use the existing plans. Create Neon `introspect-production` in `aws-us-east-1` and Pinecone `introspect-production` with its own Document Index in AWS `us-east-1`. Use the schema in [ADR-0002](adr/0002-official-only-pinecone-document-index.md). Create fresh LithosAI and WorkOS Production API keys and an independent cookie secret. If a provider requires a paid upgrade, record the price on #50 and stop that step.
   - **Owner launch waiver ([#50#issuecomment-8025810771](https://github.com/SiddharthMuramkar/introspect/issues/50#issuecomment-8025810771)):** For v1 launch, the project owner explicitly approved sharing the Staging LithosAI API key and the Staging Pinecone project/index (`introspect-cca-f`, release `cca-f-knowledge-v1-2-rc-57a5896`) with Production while keeping WorkOS, Neon, `WORKOS_COOKIE_PASSWORD`, and `CRON_SECRET` strictly isolated between Staging and Production.
   - **Shared Pinecone RU monitoring caveat:** Because `pinecone_ru_usage` is tracked per Neon database, combined Staging + Production RU consumption against the shared `introspect-cca-f` Pinecone index is not auto-summed across environments; operators must monitor combined usage against published Pinecone plan limits (and verify both databases' RU counters) until a dedicated Production Pinecone project is provisioned.
3. Assign Neon migrations and release writes to a dedicated role using the direct endpoint. Give the separate pooled runtime role only its required table and sequence privileges. Verify migrations twice through the direct connection and verify the pooled runtime can operate the application. Keep production release credentials in a protected GitHub Actions `production` environment restricted to trusted release refs. Select **Production** when adding sensitive variables to Vercel. The runtime has no private Git deploy key.
4. Compare credential scopes without emitting credential values. Confirm isolated WorkOS environment and client, isolated Neon project and role, and separate `WORKOS_COOKIE_PASSWORD` and `CRON_SECRET` credentials (and separate Pinecone/LithosAI credentials once not operating under the [#50#issuecomment-8025810771](https://github.com/SiddharthMuramkar/introspect/issues/50#issuecomment-8025810771) launch waiver). From an approved isolated verification runner, prove the Preview Neon credential is refused by the Production database and a genuine Preview WorkOS session is refused by a signed-in Production endpoint (plus Preview Pinecone refusal when using a dedicated Production Pinecone project). Record only same/different and pass/fail. Verify Production uses its own resources when the same operations run with Production credentials.
5. Verify current [LithosAI prices](https://www.lithosai.com/pricing/) and [Pinecone prices](https://www.pinecone.io/pricing/) against the actual plans or billing evidence. Record rates, date and the reservation calculation. The app uses integer micro-USD for the USD 10 UTC-day and USD 200 UTC-month platform inference caps—plus a USD 1 UTC-day aggregate guest spend pool (`1,000,000` micro-USD), a 5-message lifetime guest **Tutor** cap, and a 10-new-guests-per-IP-per-UTC-day creation cap—including open and retained reservations. The amount reserved per attempt must cover the configured uncached input and completion token ceilings at verified rates. Record the Pinecone RU budget and verify its 70% and 90% alerts and 95% discretionary search cap. Prove the inference caps reject an over-budget attempt before provider dispatch, using controlled test state. Never spend up to the caps just to test the guard.
6. Wait for the candidate's required GitHub checks and keep the Production alias on its prior deployment while preparing the release. Record the candidate app SHA, private content SHA, manifest hash, release ID, Production namespace and the previously verified rollback pair. Include this runbook in the candidate PR. Record the actual Git SHA and deployment ID created from `main` after merge. Treat any subsequent app commit or content-release change as a new candidate for the launch gates.

### Environment names

| Placement | Names |
| --- | --- |
| Vercel Production runtime | `APP_ORIGIN`, `DATABASE_URL`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD`, `PINECONE_INDEX_HOST`, `PINECONE_API_KEY`, `LITHOSAI_API_KEY`, `CRON_SECRET` |
| Vercel Production runtime, when configured | `PINECONE_MONTHLY_RU_BUDGET`, `TELEMETRY_PSEUDONYM_SALT`, `GUEST_IP_HASH_SALT`, `AUTH_SIGN_UP_ENABLED` (`true` to keep sign-up open), `TUTOR_ULTRA_ENABLED` (see below) |
| Protected GitHub `production` publisher | `DATABASE_URL_UNPOOLED`, `PINECONE_INDEX_HOST`, `PINECONE_API_KEY`, `CONTENT_DEPLOY_KEY` |
| Main-only GitHub `drift-monitor` environment | `DRIFT_DATABASE_URL` (must point to Production's read-only release database; currently points to Staging until the release agent repoints it and verifies it via `workflow_dispatch` in [#230](https://github.com/SiddharthMuramkar/introspect/issues/230)) |
| Protected live verification runner | `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `PREVIEW_PRIMARY_EMAIL`, `PREVIEW_PRIMARY_PASSWORD`, `PREVIEW_SECONDARY_EMAIL`, `PREVIEW_SECONDARY_PASSWORD`, `PREVIEW_TERTIARY_EMAIL`, `PREVIEW_TERTIARY_PASSWORD`, `VERCEL_PROTECTION_BYPASS` if needed |

`TUTOR_ULTRA_ENABLED` decides whether "Show me another way", going over mistakes and extra practice run on LithosAI Ultra ([ADR-0009](adr/0009-tutor-tier-and-effort-by-turn-kind.md)). Only the exact value `1` turns it on. Leave it unset until the check on Staging in [#157](https://github.com/SiddharthMuramkar/introspect/issues/157) has passed. To switch, change this one variable in Vercel and redeploy the current deployment. Prices and limits don't depend on it.

Generate 32 random bytes, encode them as base64url, and set that unique `CRON_SECRET` in Vercel Production only. Set optional `GUEST_IP_HASH_SALT` (recommended in Production; falls back to `TELEMETRY_PSEUDONYM_SALT` / `WORKOS_COOKIE_PASSWORD` when omitted) for daily guest-IP bucket hashing. The pooled runtime role needs `DELETE` and expiry-column read access on `operational_telemetry`, `SELECT`/`INSERT`/`UPDATE`/`DELETE` on `guest_ip_creations`, and `DELETE` on `learners` (for expired guest pruning and guest-to-account conversion cleanup). After the first Production deploy, verify the job is registered for the daily 04:00 UTC window and its first scheduled request returns 200. The response contains only the aggregate counts `deletedCount`, `deletedGuestCount`, and `deletedIpBucketCount`. A 401 means credential configuration needs attention. [Vercel Cron Jobs](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)

Set `APP_ORIGIN` to the exact Production origin without a trailing slash. The live-verification script uses the `PREVIEW_*` variable names for either target. Supply **Production** controlled identities and credentials to those variables for a Production run. Supply secrets through the runner environment with shell tracing disabled. Keep local defaults for other environments out of the Production runner.

## Publish and rehearse with signup closed

Use a trusted checkout of the candidate and an exact-revision checkout of the private bank. Use a new versioned namespace in the Production index and preserve the earlier verified namespace. Validate the real 12 sample fingerprints and exact-revision approvals before deploying to learners. Keep private checkout contents and detailed QA diagnostics in the protected lane.

Run the following from the repository root with Production values already injected. The non-secret variables `EXAM_CODE` (default `ccar-f`; one of `ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`), `PRIVATE_CONTENT_DIR`, `FINGERPRINTS_FILE`, `CONTENT_RELEASE_ID`, `CONTENT_NAMESPACE`, `RELEASE_ACTOR`, and `RELEASE_EVIDENCE_DIR` identify the target Exam, approved local paths, and release. The fingerprint file must resolve within the private checkout. Ensure `pdftotext` (from `poppler-utils`, e.g. `apt-get install poppler-utils` on Debian/Ubuntu or `brew install poppler` on macOS) is installed on `PATH` before running `scripts/corpus-ingest.ts`, which invokes `pdftotext -layout` to extract text from the official Exam Guide PDF.

```bash
pnpm db:migrate
pnpm db:migrate
pnpm content:cli validate --exam "$EXAM_CODE" --public-dir content --private-dir "$PRIVATE_CONTENT_DIR" \
  --fingerprints-file "$FINGERPRINTS_FILE" --release-mode --safe-aggregate-only
pnpm exec tsx scripts/corpus-ingest.ts --exam "$EXAM_CODE" --manifest full --namespace "$CONTENT_NAMESPACE"
pnpm exec tsx scripts/eval-retrieval.ts --exam "$EXAM_CODE" --namespace "$CONTENT_NAMESPACE"
pnpm content:cli publish --exam "$EXAM_CODE" --public-dir content --private-dir "$PRIVATE_CONTENT_DIR" \
  --fingerprints-file "$FINGERPRINTS_FILE" --release-id "$CONTENT_RELEASE_ID" \
  --namespace "$CONTENT_NAMESPACE" --actor "$RELEASE_ACTOR" --safe-aggregate-only
pnpm content:cli activate --exam "$EXAM_CODE" --private-dir "$PRIVATE_CONTENT_DIR" \
  --fingerprints-file "$FINGERPRINTS_FILE" --release-id "$CONTENT_RELEASE_ID" \
  --namespace "$CONTENT_NAMESPACE" --actor "$RELEASE_ACTOR" --safe-aggregate-only
pnpm content:cli status
```

For non-Architect Exams (`ccdv-f`, `ccar-p`, `ccdv-p`), omit `--public-dir` to default to `content/courses/$EXAM_CODE`, and pass `--release-profile hidden_course` on `publish` / `activate` while rehearsing a Hidden Course (`active_release.live_since IS NULL`).

### Multi-exam CLI subcommands and Hidden Course controls

| Subcommand | Purpose and key flags |
| --- | --- |
| `status` | `pnpm content:cli status` — read-only DB check (`--database-url` only; zero disk or Pinecone reads) showing every Exam's `active_release` row (`live` vs `hidden`), release history, and data-driven `rollbackSafeDeployFloor` |
| `publish` | `pnpm content:cli publish --exam <code> --release-id <id> --namespace <ns> --private-dir <dir> --fingerprints-file <file> [--release-profile full_course\|hidden_course] --actor <actor> --safe-aggregate-only` |
| `activate` | `pnpm content:cli activate --exam <code> --release-id <id> --namespace <ns> --private-dir <dir> --fingerprints-file <file> [--release-profile full_course\|hidden_course] --actor <actor> --reason "<text>" --safe-aggregate-only` |
| `open-course` | `pnpm content:cli open-course --exam <code> --private-dir <dir> --fingerprints-file <file> --actor <actor> --reason "<text>" --safe-aggregate-only` — runs full `full_course` Gates 0–3 on a hidden non-Architect Exam and sets `active_release.live_since = now()` |
| `hide-course` | `pnpm content:cli hide-course --exam <code> --actor <actor> --reason "<text>"` — clears `active_release.live_since` back to `NULL` for a live non-Architect Exam while preserving its `active_release` row, attempts, and all Learner rows |
| `rollback` | `pnpm content:cli rollback --exam <code> --to-release-id <id> --namespace <ns> --actor <actor> --reason "<text>"` — atomically switches that Exam's `active_release` to a prior registered pair (`--exam` is required once 2+ rows exist in `active_release`; rolling back a live Exam enforces the pre-open floor) |
| `preview-access` | `pnpm content:cli preview-access --email <dedicated-account-email> --on\|--off` — toggles `learners.can_open_hidden_courses` for a single signed-in, non-guest Learner account |

> **Second-account rule for `preview-access`:** Enable hidden-course preview access (`preview-access --on`) **only on a dedicated second account**, never on an active Architect Foundations study account. Shared Lessons share completion across Courses, so finishing a Shared Lesson while previewing a Hidden Course marks it finished in Architect Foundations too. Turn preview access off (`preview-access --off`) once rehearsal finishes.

Rerun publish on the same release ID and namespace and verify idempotence. Record public-safe counts, approval and fingerprint gate status, candidate anchor resolution, Recall@5, MRR@5 and latency from the release gates. Verify the active Neon pointer contains the exact `(exam_id, content_release_id, pinecone_namespace)` tuple together.

Run the function ceiling probe on the same Production target and project using an isolated, protected, temporary deployment with `vercel deploy --prod --skip-domain`. Leave route-level `maxDuration` unset. Check 140 seconds returns HTTP 200 and 170 seconds returns a platform timeout at approximately 150 seconds. Run the requests concurrently, record only status, duration and target, then remove the temporary deployment. Confirm the release deployment has no probe route.

With signup still closed, exercise the Production main deployment at its exact origin. Record the Vercel deployment ID and Git SHA, and read `active_release` before and after each gate. Run the live acceptance harness with real adapters and both controlled learners (pass `--exam <code>`, defaulting to `ccar-f`; non-AF Exams require a registered acceptance catalog and fail fast if absent).

```bash
pnpm exec tsx scripts/verify-preview-acceptance.ts --exam "$EXAM_CODE" --base-url "$APP_ORIGIN" \
  --lesson-id topic-1-3-lesson-3 --topic-test-form-id tt-1-3-end --mock-form-id mock-exam-1 \
  --out-json "$RELEASE_EVIDENCE_DIR/production-acceptance.json" \
  --out-md "$RELEASE_EVIDENCE_DIR/production-acceptance.md"
```

### Weekly official-source drift monitor

The scheduled workflow (`.github/workflows/weekly-drift-monitor.yml`, Mondays 06:00 UTC on `main`) loads Anthropic's live certification page in headless Chromium to check all four official exam guides (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`), official `llms.txt` manifests, and tagged official URLs against every live active release (skipping Hidden Courses under `--public-safe-only` / `--create-issue`). Pass `--exam <code>` locally (or the optional `exam` input on manual `workflow_dispatch`) to scope a run to one Exam; omit `--exam` to check all four guides and all eligible active releases (`--exam` cannot be combined with `--release-id`).

`DRIFT_DATABASE_URL` in the main-only `drift-monitor` GitHub environment must point to Production's read-only release database (with `SELECT` on `active_release`, content/reference metadata, and only `(content_release_id, scenario_id, form_id, display_order)` on `scenarios` — never `scenarios.title`, answer keys, or rationales). It currently points to Staging until the release agent repoints it to Production's read-only release database and verifies it with a manual `workflow_dispatch` dry run in [#230](https://github.com/SiddharthMuramkar/introspect/issues/230).

The controlled-account browser rehearsal must cover the full signed-in Course Home → Lesson and Interactive Widget → cross-device resume → unassisted Topic Test → deterministic Results → Debrief and Drill → Mastery path. Verify Mock Exam timing and expiry, quota and Stop behavior, redacted telemetry and alerts, atomic release switch and rollback (verifying that reopening an unfinished **Lesson** migrates to the active release while completed **Lessons**, active/submitted **Topic Tests** and **Mock Exams**, and **Debriefs** stay pinned to their original release), and second-account isolation. Verify that WorkOS and the app's `/sign-up` both refuse uninvited account creation (unauthenticated guest access to **Lesson** 1.1.1 remains open under guest caps while `AUTH_SIGN_UP_ENABLED` is unset). Use the deliberate rollback rehearsal to confirm the known-good registered pair and compatible deployment can be restored. Return to the candidate pair and rerun launch gates against the original candidate deploy and release.

Record on #50 the result and redacted evidence link for each gate, with the exact app commit, deployment ID, release ID and namespace. Keep signup closed for missing or failed evidence.

## Open signup and monitor for one hour

Once the closed-signup gates pass and #49 is closed, open **Allow sign-up** in WorkOS Production, set `AUTH_SIGN_UP_ENABLED=true` in Vercel Production and redeploy the same candidate. Read both back, record the UTC opening timestamp, and verify a new account can register, verify its email and open a Lesson. Repeatedly check the Production deployment and the read-only aggregate query below for the next full hour. Capture a baseline immediately before opening, checks at least every five minutes after opening, and a final result after 60 minutes. Use a read-only Production Postgres connection and set `signup_opened_at` in `psql` with `-v signup_opened_at=...` to the opening timestamp including its timezone.

```sql
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';

SELECT exam_id, content_release_id, pinecone_namespace, live_since
FROM active_release
ORDER BY singleton_id ASC;

SELECT count(*) FILTER (WHERE created_at >= :'signup_opened_at'::timestamptz) AS launch_alerts,
       count(*) FILTER (WHERE alert_kind = 'answer_disclosure'
                         AND (created_at >= :'signup_opened_at'::timestamptz
                              OR (paused_traffic AND resolved_at IS NULL))) AS answer_disclosures,
       count(*) FILTER (WHERE severity = 'critical' AND resolved_at IS NULL) AS open_critical_alerts
FROM operational_alerts;

WITH attempts AS (
  SELECT count(*) AS total,
         count(*) FILTER (
           WHERE provider_status IN ('error', 'failed', 'timeout', 'unavailable', 'empty', 'incomplete_empty')
              OR http_status >= 500 OR http_status = 429
         ) AS failures
  FROM operational_telemetry
  WHERE provider = 'lithosai'
    AND mode IN ('lesson', 'debrief', 'drill')
    AND provider_status NOT IN ('stopped', 'aborted', 'quota_rejected')
    AND created_at >= :'signup_opened_at'::timestamptz
)
SELECT total, failures, round(100.0 * failures / nullif(total, 0), 2) AS failure_percent
FROM attempts;

SELECT coalesce(sum(coalesce(actual_cost_microusd, reserved_cost_microusd))
                  FILTER (WHERE created_at >= date_trunc('day', now())), 0) AS utc_day_microusd,
       coalesce(sum(coalesce(actual_cost_microusd, reserved_cost_microusd)), 0) AS utc_month_microusd
FROM spend_reservations
WHERE status IN ('reserved', 'settled', 'ceiling_retained')
  AND created_at >= date_trunc('month', now())
  AND created_at <= now();

COMMIT;
```

Require the expected deployment and release, no alerts or answer disclosure, Tutor failure rate at most 5%, and spend at or below 10,000,000 daily and 200,000,000 monthly micro-USD. Compare the unrounded failure ratio. A zero denominator gives no failure-rate evidence. Run a controlled Tutor smoke request before declaring the watch successful. Also check `/api/health` returns `ok: true` and confirm WorkOS signup and the verified Lesson path. Retain only aggregate evidence. Close #50 after the watch passes and record the opening and verification timestamps.

## Close signup and roll back

If any launch or watch check fails, immediately set WorkOS Production **Allow sign-up** off, remove `AUTH_SIGN_UP_ENABLED` from Vercel Production and redeploy. Read both back and confirm uninvited account creation is refused (note that unauthenticated guest access to **Lesson** 1.1.1 remains open under guest caps). Save redacted evidence and use the compatible, rehearsed rollback target. If first-launch rollback has no safe prior content pair, keep signup closed and serve the recorded safe deployment while restoring a verified pair.

```bash
pnpm content:cli rollback --exam "$EXAM_CODE" --to-release-id "$ROLLBACK_RELEASE_ID" \
  --namespace "$ROLLBACK_NAMESPACE" --actor "$RELEASE_ACTOR" \
  --reason "Production launch gate failed"
pnpm content:cli status
```

### Application rollback floor rule (apply the stricter floor)

Before running `vercel rollback`, check **both** rollback floors and obey whichever is **stricter**:

1. **Data floor (`rollbackSafeDeployFloor` from `pnpm content:cli status`):**
   - `any` (any compatible deploy) when no second-exam Learner rows exist and no active or attempt-pinned release contains multiple-response items.
   - `#200` (`multi_exam`) once any second-exam Learner rows exist.
   - `#201` (`multi_response`) while any active or attempt-pinned release contains multiple-response items.
2. **Schema operational minimum:** Once migration `0037` has been applied, the database schema enforces `#200` as the minimum compatible application deployment even when `pnpm content:cli status` reports `any` (no new-Exam Learner data).

Applying the stricter floor means: after migration `0037`, never roll the application deployment back earlier than `#200`, and while any active or attempt-pinned release contains multiple-response items, never roll back earlier than `#201`.

If the fault is in the application or deployment, also use `vercel rollback "$ROLLBACK_DEPLOYMENT"` for the recorded previous compatible Production deployment that satisfies the stricter floor above. Verify the alias, every Exam's active pair, signup closure, learner isolation, and post-rollback session behavior (unfinished **Lessons** migrating to the active release while completed **Lessons**, active/submitted **Topic Tests** and **Mock Exams**, and **Debriefs** stay pinned). Keep prior namespaces, release history and additive migrations. Document the failure and rerun all applicable launch gates on the repaired commit and release before reopening signup.
