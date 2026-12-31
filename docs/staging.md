# Staging & Preview Environment Specification and Runbook

This document records the Staging/Preview topology, private graded-content Git storage boundaries, secret/variable names (never values), verification results from Ticket #25 (including verified WorkOS Staging readback), the deploy-key verification workflow on `main`, and exact commands to rerun every check.

> **Security invariant:** Never store, print, commit, or log any secret value (deploy key private keys, API keys, database URLs with credentials, cookie passwords, or test learner credentials) in this repository, CI logs, or issue comments. Production provisioning is strictly out of scope here (tracked in #50).

---

## 1. Staging Origin, Branch, and Vercel Compute Settings

| Setting | Value |
| --- | --- |
| Vercel Team / Project | `acme-ef4b` / `introspect` (`prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV`) |
| Connected Git Repository | `SiddharthMuramkar/introspect` (GitHub) |
| Staging Branch | `staging`. **It does not exist on GitHub right now** (checked 2026-12-28). Vercel serves the domain below from a branch of this name, so pushing it brings Staging back: see [section 7](#7-check-ultra-on-staging-157). The last deployment from it is `1a5952f` of 2026-12-24 |
| Fixed Staging Domain | `https://introspect-staging.vercel.app` (`gitBranch: "staging"`, verified) |
| Other Project Domains | Left untouched (`introspect-psi.vercel.app`, `idead-to-shipped.app`, `www.idead-to-shipped.app`) |
| Compute Mode | Node.js Fluid Compute (`resourceConfig.fluid = true`) |
| Function Region | `iad1` (`resourceConfig.functionDefaultRegions = ["iad1"]`) |
| Default Function Timeout | `150` seconds (`resourceConfig.functionDefaultTimeout = 150`) |
| Deployment Protection | Enabled (`ssoProtection.deploymentType = "all_except_custom_domains"`). Automated checks use Protection Bypass for Automation (`vercel curl`). |

---

## 2. Private Graded-Content Storage & Read-Only Deploy Keys

Graded **Topic Tests**, **Mock Exams**, answer keys, per-option rationales, exact-revision reviewer approvals, and private fingerprints of official Exam Guide sample questions live exclusively in a separate private Git repository:

| Resource | Configuration |
| --- | --- |
| Private Content Repository | `SiddharthMuramkar/introspect-content` (`visibility: PRIVATE`, default branch `main`) |
| Seeded Top-Level Layout | `README.md`, `topic-tests/`, `mock-exams/`, `approvals/`, `fingerprints/` |
| Local Checkout Path (App Repo) | `content-private/` (listed in `.gitignore`; never committed to `SiddharthMuramkar/introspect`) |
| Staging QA & Publish Deploy Key | `staging-publish-ro` on `SiddharthMuramkar/introspect-content` (key ID `174217228`, `read_only: true`, public fingerprint `SHA256:voaCwESUvAUNLXwfwVgr5KWE7m5IR7e4nB1sa4YI6W0`) |
| Staging Actions Secret | Protected environment `staging` (`id: 31867870379`, `branch_policy`-only protection restricted to `main` & `staging`) secret `CONTENT_DEPLOY_KEY` on `SiddharthMuramkar/introspect` |
| Repository-Level Content Secret | **None** — repo-wide `CONTENT_DEPLOY_KEY` deleted and legacy `ci-qa-ro` deploy key (`174217226`) revoked so public PR workflows remain 100% secret-free |
| Vercel Content Credentials | **None** — the running app never reads `introspect-content`; no content deploy key exists in Vercel. |

Both local temporary private key files were shredded and deleted immediately after storing the GitHub Actions secrets and verifying read/write-rejection behavior.

---

## 3. Environment Variables and Secret Names (Names Only)

### GitHub Actions (`SiddharthMuramkar/introspect`)

- **Repository secrets:** **None** (repo-wide `CONTENT_DEPLOY_KEY` deleted so PR CI stays strictly secret-free)
- **Protected `staging` environment (`branch_policy`-only protection restricted to `main` & `staging` branches) secret:** `CONTENT_DEPLOY_KEY` (maps to `staging-publish-ro`)

### Vercel Preview (`target: preview`)

- **Plain configuration variables:**
  - `APP_ORIGIN` = `https://introspect-staging.vercel.app` (exact origin, no trailing slash)
  - `PINECONE_INDEX_HOST`
  - `WORKOS_CLIENT_ID`
  - `PINECONE_INDEX_NAME` _(provisioning metadata only; unused by app runtime, which reads `PINECONE_INDEX_HOST` exclusively)_
- **Sensitive secrets (write-only in Vercel, verified from inside a Preview deployment):**
  - `DATABASE_URL` (Neon Staging pooled runtime role)
  - `DATABASE_URL_UNPOOLED` (Neon Staging direct unpooled migration/publisher role)
  - `PINECONE_API_KEY`
  - `LITHOSAI_API_KEY`
  - `WORKOS_API_KEY`
  - `WORKOS_COOKIE_PASSWORD`
- **Optional v2 runtime variables (when configured):**
  - `GUEST_IP_HASH_SALT` (salted hash key for daily guest-IP buckets; falls back to `TELEMETRY_PSEUDONYM_SALT` / `WORKOS_COOKIE_PASSWORD` when omitted)
  - `TELEMETRY_PSEUDONYM_SALT`
  - `PINECONE_MONTHLY_RU_BUDGET`
  - `TUTOR_ULTRA_ENABLED` (only the exact value `1` turns it on to run "Show me another way", going over mistakes and extra practice on LithosAI Ultra; any other value or none keeps them on Base; set it for the branch `staging` alone — see [section 7](#7-check-ultra-on-staging-157) and [ADR-0009](adr/0009-tutor-tier-and-effort-by-turn-kind.md))
  - _(`AUTH_SIGN_UP_ENABLED` is intentionally left unset in Staging so account creation stays closed.)_

### Vercel Development (`target: development`)

- `APP_ORIGIN` = `http://localhost:3000`
- `DATABASE_URL`
- `DATABASE_URL_UNPOOLED`
- `NEON_PROJECT_ID` _(provisioning metadata only; unused by app runtime)_
- `PINECONE_API_KEY`
- `PINECONE_INDEX_HOST`
- `PINECONE_INDEX_NAME` _(provisioning metadata only; unused by app runtime)_
- `PINECONE_PROJECT_ID` _(provisioning metadata only; unused by app runtime)_
- `LITHOSAI_API_KEY`
- `WORKOS_API_KEY`
- `WORKOS_CLIENT_ID`
- `WORKOS_COOKIE_PASSWORD`
- `TEST_LEARNER_EMAIL`
- `TEST_LEARNER_PASSWORD`
- Optional v2 runtime variables (when configured locally): `GUEST_IP_HASH_SALT`, `TELEMETRY_PSEUDONYM_SALT`, `PINECONE_MONTHLY_RU_BUDGET`

### Vercel Production (`target: production`)

- At the Ticket #25 Staging baseline, Production had `0` variables configured. Production is now provisioned separately and documented in [`docs/production.md`](production.md) (tracked in #50).

---

## 4. WorkOS Staging Configuration (Verified via Readback)

### Verified via WorkOS User Management REST API
- **Test learner (`TEST_LEARNER_EMAIL`):** Verified present in WorkOS Staging (`userId: user_01MAGDEPJ3B8GNDQ46CXCMVTH9`, `emailVerified: true`, created `2026-12-23T02:59:57.633Z`). No invitations were sent.

### Verified via Authenticated WorkOS MCP Readback (2026-12-23)
WorkOS project `introspect` (**Staging environment only**) was configured and verified by readback:

1. **Public sign-up:** `authkitSettings.userlandSettings.allowSignUp = false` (**OFF** — pre-created/invited users only).
2. **Callback URIs** (`defaultAuthkitApplication`, exact list — no wildcards, no other hosts):
   - `https://introspect-staging.vercel.app/callback` (**default**)
   - `http://localhost:3000/callback`
3. **Logout URIs** (`defaultAuthkitApplication`, exact list — no wildcards, no other hosts):
   - `https://introspect-staging.vercel.app/` (**default**)
   - `http://localhost:3000/`
4. **Web origins / CORS** (`defaultAuthkitApplication`, exact list — no wildcards, no other hosts):
   - `https://introspect-staging.vercel.app`
   - `http://localhost:3000`

### Hardened `#25` Private Credential Scope & Staging Push Verifier (Verified 2026-12-24)
- Repo-wide `CONTENT_DEPLOY_KEY` secret deleted from `SiddharthMuramkar/introspect` (`gh secret list` returns zero repo secrets) and legacy `ci-qa-ro` deploy key (`174217226`) revoked on `SiddharthMuramkar/introspect-content`.
- `staging` GitHub environment (`id: 31867870379`) enforces `branch_policy`-only protection (`rule 77987913`) restricting deployment access strictly to `main` (`72387014`) and `staging` (`72387017`), with environment variable `STAGING_CONTENT_RC_SHA` pinning the immutable private RC commit SHA. (The earlier required-reviewer rule `77987912` is no longer enforced; branch policy alone governs `staging` environment access.)
- Only `staging-publish-ro` (`174217228`, `read_only: true`) remains attached to `SiddharthMuramkar/introspect-content` and scoped exclusively to the protected `staging` environment.
- **Why default-branch dispatch was blocking before merge:** GitHub Actions only registers a `workflow_dispatch` workflow in the Actions API/UI once the workflow file exists on the repository's default branch (`main`). Pushing audited `push: branches: [staging]` triggers in `.github/workflows/verify-content-deploy-keys.yml` and `.github/workflows/content-qa.yml` (both gated behind `environment: staging` with `branch_policy` protection and strict ref guards) exercises both the read-only deploy-key proof and full private Content QA on the allowlisted `staging` branch without prematurely merging to `main` or triggering an unprepared Production deployment. Once merged to `main`, `workflow_dispatch` also operates from `main` and `staging`.
- Staging Preview `PINECONE_INDEX_HOST` (env `ZXdwnc3LnWBSAVLy`) verified with explicit `https://` scheme (`https://introspect-cca-f-klxtwvv.svc.aped-4627-b74a.pinecone.io`).

---

## 5. Verification Evidence Recorded (2026-12-23)

1. **Private content repo:** `SiddharthMuramkar/introspect-content` created as `PRIVATE`, seeded at commit `b971ec7` with `README.md` and `topic-tests/`, `mock-exams/`, `approvals/`, `fingerprints/`. Unauthenticated `GET https://api.github.com/repos/SiddharthMuramkar/introspect-content` returned HTTP `404`.
2. **Read-only deploy keys:** Both `ci-qa-ro` (ID `174217226`) and `staging-publish-ro` (ID `174217228`) verified `read_only: true` via GitHub API and directly via SSH (`git ls-remote` and `git clone` succeeded; both `git push --dry-run` and `git push` failed with exit code `128`: `ERROR: The key you are authenticating with has been marked as read only.`). Temporary local key files were shredded and deleted.
3. **Staging branch & domain** (the branch was deleted later)**:** `origin/staging` pushed from `origin/main` (`2c7589ce9a6ab41013c2703e61e0849d46d27fcb`). Preview deployment `dpl_B3KQ2GGG89cjKQyN2Q7f3nq7NMUi` built `staging` and aliased `https://introspect-staging.vercel.app`. Unauthenticated request returned HTTP `302` (Deployment Protection active); `vercel curl` bypass request to `/CLAUDE.md` returned HTTP `200`.
4. **Preview 5-provider probe** (executed on a throwaway Preview deployment, then removed along with its temp directory):
   - `neonPooled`: `pass` (`SELECT 1`, `1053 ms`)
   - `neonUnpooled`: `pass` (`SELECT 1`, `616 ms`)
   - `pinecone`: `pass` (`describeIndexStats`, `126 ms`)
   - `lithosai`: `pass` (`GET /v1/models`, HTTP `200`, `83 ms`)
   - `workos`: `pass` (`GET /user_management/users?limit=1`, HTTP `200`, `94 ms`)
   - Runtime metadata: `vercelEnv: "preview"`, `region: "iad1"`, `appOrigin: "https://introspect-staging.vercel.app"`, `hasContentDeployKey: false`.
5. **150-second function ceiling probe** (tested without route-level `maxDuration` override to verify the Vercel project default):
   - `140s` request (`/api/probe-sleep?seconds=140`): HTTP `200` (`elapsedMs: 140001`, total `140.84 s`, `region: "iad1"`).
   - `170s` request (`/api/probe-sleep?seconds=170`): HTTP `504` (`FUNCTION_INVOCATION_TIMEOUT`, total `150.73 s`).
6. **Production isolation (historical #25 baseline):** `vercel api /v9/projects/prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV/env` confirmed `0` variables targeting `production` during Staging bring-up. Production is now provisioned under #50 — see [`docs/production.md`](production.md).
7. **Cleanup:** Throwaway Preview probe deployment (`introspect-q6gvqhubz-acme-ef4b.vercel.app`) removed via `vercel remove --yes`, temp probe directory deleted, and verified absent from recent deployments.

---

## 6. How to Rerun Each Check

### A. Verify private content repository visibility
```bash
curl -s -o /dev/null -w "%{http_code}\n" https://api.github.com/repos/SiddharthMuramkar/introspect-content
# Expected: 404
gh repo view SiddharthMuramkar/introspect-content --json nameWithOwner,isPrivate,visibility,defaultBranchRef
```

### B. Verify read-only deploy keys via GitHub Actions workflow
Dispatch `.github/workflows/verify-content-deploy-keys.yml` on `main`:
```bash
gh workflow run verify-content-deploy-keys.yml --repo SiddharthMuramkar/introspect
gh run list --workflow verify-content-deploy-keys.yml --repo SiddharthMuramkar/introspect --limit 3
gh api repos/SiddharthMuramkar/introspect-content/keys --jq '.[] | {id, title, read_only, verified}'
```
Both `verify-repo-secret-absent` and `verify-staging-env-key` jobs must pass (zero repo-wide secret; staging checkout succeeds and dry-run push is rejected as read-only). When dispatched manually on `main`, `verify-production-env-key` also runs in parallel against the `production` environment deploy key.

### C. Verify Vercel Staging domain, settings, `APP_ORIGIN`, and Production isolation
```bash
# Project compute & timeout settings (never prints env secrets)
vercel api /v9/projects/prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV --raw | jq '{
  id, name, resourceConfig, defaultResourceConfig, ssoProtection, serverlessFunctionRegion
}'

# Domains bound to staging branch
vercel api /v9/projects/prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV/domains --raw | jq '.domains | map({name, gitBranch, verified, redirect})'

# Env variable names & targets ONLY (redacts all non-APP_ORIGIN values)
vercel api /v9/projects/prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV/env --raw | jq '.envs | map({
  key, target, type, value: (if .key == "APP_ORIGIN" then .value else "<redacted>" end)
})'

# Production env count (0 at #25 baseline; now provisioned under #50 — see docs/production.md)
vercel api /v9/projects/prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV/env --raw | jq '[.envs[] | select(.target | index("production"))] | length'

# Deployment Protection active on staging domain (expect 302/401 without bypass)
curl -sS -o /dev/null -w "Unauth HTTP %{http_code}\n" https://introspect-staging.vercel.app/
```

### D. Rerun Preview provider & 150-second ceiling probe
1. Create a temporary directory outside the repository with `.vercel/project.json` pointing to `prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV` / `team_bKBdYXJTLJh3OlFwRrKjbL2c`, `vercel.json` (`framework: "nextjs"`, `regions: ["iad1"]`, `fluid: true`, no `maxDuration`), and two routes:
   - `/api/probe-providers`: runs `SELECT 1` on `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, `describeIndexStats()` on `PINECONE_INDEX_HOST` with `PINECONE_API_KEY`, `GET https://api.lithosai.cloud/v1/models` with `LITHOSAI_API_KEY`, and `GET https://api.workos.com/user_management/users?limit=1` with `WORKOS_API_KEY`. Return only `pass`/`fail` statuses and non-secret metadata.
   - `/api/probe-sleep?seconds=N`: awaits `N` seconds with no route-level `maxDuration` export.
2. Deploy to Preview (never `--prod`): `vercel deploy --yes`.
3. Exercise via `vercel curl` (Protection Bypass):
   - `vercel curl https://<probe-url>/api/probe-providers` → expect all 5 `"pass"` and `appOrigin: "https://introspect-staging.vercel.app"`.
   - `vercel curl "https://<probe-url>/api/probe-sleep?seconds=140" -- --max-time 220` → expect HTTP `200`.
   - `vercel curl "https://<probe-url>/api/probe-sleep?seconds=170" -- --max-time 220` → expect HTTP `504` (`FUNCTION_INVOCATION_TIMEOUT`) at ~150s.
4. Remove the throwaway deployment and temp directory immediately:
   ```bash
   vercel remove <probe-host> --confirm-name <probe-host> --yes
   rm -rf <temp-probe-dir>
   ```

### E. Verify WorkOS Staging test learner and dashboard-plane settings
1. **Test learner existence (API key, in-memory only — never echo credentials):** Query `GET https://api.workos.com/user_management/users?email=<encoded>` with `Authorization: Bearer $WORKOS_API_KEY` and verify the user ID and `email_verified: true`.
2. **Dashboard-plane settings (verified via WorkOS MCP readback on 2026-12-23):** Confirm `authkitSettings.userlandSettings.allowSignUp === false` and that `defaultAuthkitApplication` Callback, Logout, and Web Origin lists match Section 4 exactly with no wildcards or extra hosts (with staging HTTPS set as defaults).

### F. Verify the weekly official-source drift monitor

The weekly workflow (`.github/workflows/weekly-drift-monitor.yml`) runs from `main` using `DRIFT_DATABASE_URL` in the separate main-only `drift-monitor` environment. It installs Playwright Chromium to render Anthropic's live certification page (`#sj-cert-table`), checks all four exam guides (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`), official `llms.txt` manifests, and tagged official URLs, and reports impact across every live active release per Exam (skipping Hidden Courses with `live_since IS NULL` under `--public-safe-only` and `--create-issue`). Keep release publishing and deploy keys in their protected environments.

Consistent with [`docs/production.md`](production.md), `DRIFT_DATABASE_URL` in `drift-monitor` currently targets Staging until the release agent repoints it to Production's read-only release database and verifies it with a manual `workflow_dispatch` dry run in [#230](https://github.com/SiddharthMuramkar/introspect/issues/230).

Run the workflow manually on `main` with `create_issue: false` (and optional `exam` input such as `ccar-f`, `ccdv-f`, `ccar-p`, or `ccdv-p`; omit `exam` to check all four guides and every live active release; do not combine `exam` and `release_id`) to verify per-exam active releases and captured baselines. The public artifact and scheduled errata issue label affected Exam(s) and list official source changes, affected Lessons, and aggregate counts for Topic Tests and Mock Exams (never item IDs, scenario titles, or graded wording; the public-safe path queries only `(content_release_id, scenario_id, form_id, display_order)` on `scenarios`). Run a local private dry run with `pnpm exec tsx scripts/drift-monitor.ts [--exam <code>]` against a read-only release database role with `scenarios.title` access to inspect all active releases (including Hidden Courses), scenario titles, and item-level impact privately.

---

## 7. Check Ultra on Staging (#157)

`TUTOR_ULTRA_ENABLED` decides whether "Show me another way", going over mistakes and extra practice run on Ultra. This check runs the same 188 questions with the setting off and then on, and compares them. Two scripts do the work:

- `scripts/staging-learners.ts` creates and deletes the test Learners. It refuses every WorkOS environment that is not introspect Staging.
- `scripts/staging-ultra-check.ts` runs the questions, reads the server's own first-word times, and times each new view in a real browser. It refuses every site that is not Staging.

Each run needs seven Learners who have sent nothing in the last 24 hours. Each of them sends at most 27 messages, at most five a minute. So 14 Learners cover both runs on one day. A run takes about ten minutes or more, depending on how fast the Tutor answers.

**State found on 2026-12-28 (read-only checks):**

| Needed | Found |
| --- | --- |
| Branch `staging` | Missing |
| Migrations | Only `0001` to `0009` are applied. Every later file in `migrations/` is missing |
| Active content release | `cca-f-knowledge-v1-2-rc-57a5896`, an old one with 38 Lessons. Its Pinecone namespace exists |
| `TUTOR_ULTRA_ENABLED` | Not set anywhere |
| Test Learners | None of the 14 exist |
| `STAGING_CONTENT_RC_SHA` in the GitHub environment `staging` | Points at the old private content `57a5896`. The Content QA workflow of a push to `staging` checks that commit and may fail. It does not stop the Vercel deployment |

Run everything from the root of a checkout of the commit you want to check. The commands use this:

```bash
umask 077
V=(--project introspect --scope acme-ef4b)
CHECK=~/.local/state/introspect-staging-check; mkdir -p "$CHECK"
STAGING_ENV=/path/to/.env          # holds WORKOS_CLIENT_ID and WORKOS_API_KEY of Staging
BYPASS_ENV=/path/to/bypass.env     # holds VERCEL_PROTECTION_BYPASS
```

### A. Apply the migrations

Do this before the first deployment, because the new code reads the new columns. `blue-paper-06904292` is the Neon project of Staging. Production is `flat-king-41613786`: never use it here.

```bash
export DATABASE_URL_UNPOOLED="$(neon connection-string --project-id blue-paper-06904292 --role-name neondb_owner --database-name neondb)"
pnpm db:migrate     # lists the files it applied
pnpm db:migrate     # must say "applied":[]
```

### B. Check the active content release

```bash
pnpm content:cli status
unset DATABASE_URL_UNPOOLED
```

It reports every Exam's active release (`live` vs `hidden`) and `rollbackSafeDeployFloor`, so verify the target Exam's row holds the Lessons you want to measure (`--exam <code>` defaults to `ccar-f`). With an old release, the two runs can still be compared with each other, but the numbers describe old Lessons. **Publishing the current content changes Staging for everyone, so ask the owner first.** The per-exam publish, activate, open/hide, and rollback commands are in [`docs/production.md`](production.md); use the Staging database and a namespace that Pinecone already holds, and set `STAGING_CONTENT_RC_SHA` to the same private commit.

### C. Create the branch and deploy with the setting off

```bash
git ls-remote --heads origin staging          # must print nothing
vercel env list --environment preview --git-branch staging "${V[@]}"   # must not list TUTOR_ULTRA_ENABLED
git push origin HEAD:refs/heads/staging
vercel inspect introspect-staging.vercel.app --scope acme-ef4b --wait --timeout 10m
```

If the branch exists by then, look at what is on it before you replace it. `vercel inspect` must show a deployment that was created after your push. If it still shows an old one, wait and run it again.

### D. Create the Learners

```bash
pnpm exec tsx scripts/staging-learners.ts create --env-file "$STAGING_ENV" --dry-run
pnpm exec tsx scripts/staging-learners.ts create --env-file "$STAGING_ENV"
```

It is safe to run twice. The passwords are only in `~/.local/state/introspect-staging-check/learners.json`, which only you can read. No emails are sent.

### E. First run, setting off

Close other heavy programs, because the browser on this computer is part of the measurement.

```bash
EXAM_CODE="${EXAM_CODE:-ccar-f}"
pnpm exec playwright install chromium
pnpm exec tsx scripts/staging-ultra-check.ts plan --exam "$EXAM_CODE"
pnpm exec tsx scripts/staging-ultra-check.ts run --exam "$EXAM_CODE" --ultra off --learners 1-7 \
  --env-file "$STAGING_ENV" --env-file "$BYPASS_ENV" --out "$CHECK/off.jsonl"
```

`--exam <code>` defaults to `ccar-f`, discovers Lessons from that Exam's syllabus and manifest (supporting prefixed Lesson IDs), loads `lesson_chat` turns from that Exam's registered Tutor eval set, and fails immediately if the Exam is unknown, has no registered Tutor eval set, or has fewer than 24 distinct Lessons. The run first submits a Topic Test for each Learner, with the same picks every time, so there are mistakes to go over. If it stops, add `--resume` to the same command: it asks only what is still open. It stops by itself when a turn shows the other state of the setting.

### F. Turn the setting on for Staging only, and redeploy

A changed variable reaches new deployments only.

```bash
vercel env add TUTOR_ULTRA_ENABLED --environment preview --git-branch staging \
  --value 1 --no-sensitive --yes "${V[@]}"
vercel env list --environment preview --git-branch staging "${V[@]}"
vercel env list --environment production "${V[@]}" | grep TUTOR_ULTRA_ENABLED   # must print nothing
vercel redeploy introspect-staging.vercel.app --scope acme-ef4b
vercel inspect introspect-staging.vercel.app --scope acme-ef4b   # must show the new deployment
```

### G. Second run, setting on

```bash
pnpm exec tsx scripts/staging-ultra-check.ts run --exam "$EXAM_CODE" --ultra on --learners 8-14 \
  --env-file "$STAGING_ENV" --env-file "$BYPASS_ENV" --out "$CHECK/on.jsonl"
pnpm exec tsx scripts/staging-ultra-check.ts compare "$CHECK/off.jsonl" "$CHECK/on.jsonl" | tee "$CHECK/result.md"
```

`compare` ends with exit code 1 if a criterion fails. Its text holds IDs, times and counts only, so it can go on the issue.

To repeat a run, use Learners who have rested for 24 hours, or create more with `--count 21`. All runs of a day share the app's spend cap of $10 a day.

### H. Clean up

```bash
vercel env remove TUTOR_ULTRA_ENABLED --environment preview --git-branch staging \
  --confirm-name TUTOR_ULTRA_ENABLED "${V[@]}"
vercel redeploy introspect-staging.vercel.app --scope acme-ef4b
pnpm exec tsx scripts/staging-learners.ts delete --env-file "$STAGING_ENV" --dry-run
pnpm exec tsx scripts/staging-learners.ts delete --env-file "$STAGING_ENV"
```

`delete` removes only accounts that the script created. Their test attempts and messages stay in the Staging database. Keep the branch if Staging should stay online.

### I. Switch the setting in Production (owner only)

Do this only after the check passed and the code is on `main`. It takes one setting and a redeploy, and no code.

```bash
# On
vercel env add TUTOR_ULTRA_ENABLED --environment production --value 1 --no-sensitive --yes "${V[@]}"
# Off
vercel env remove TUTOR_ULTRA_ENABLED --environment production --confirm-name TUTOR_ULTRA_ENABLED "${V[@]}"

# After either one
vercel list introspect --environment production --status READY --limit 1 --scope acme-ef4b
vercel redeploy <the deployment URL from that list> --scope acme-ef4b
```

To confirm it, open a Lesson, press "Show me another way", and look at the reply of `/api/tutor` in the browser's network panel. The header `X-Introspect-Model` ends in `-ultra` when the setting is on.
