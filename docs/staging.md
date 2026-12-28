# Staging & Preview Environment Specification and Runbook

This document records the Staging/Preview topology, private graded-content Git storage boundaries, secret/variable names (never values), verification results from Ticket #25 (including verified WorkOS Staging readback), the deploy-key verification workflow on `main`, and exact commands to rerun every check.

> **Security invariant:** Never store, print, commit, or log any secret value (deploy key private keys, API keys, database URLs with credentials, cookie passwords, or test learner credentials) in this repository, CI logs, or issue comments. Production provisioning is strictly out of scope here (tracked in #50).

---

## 1. Staging Origin, Branch, and Vercel Compute Settings

| Setting | Value |
| --- | --- |
| Vercel Team / Project | `acme-ef4b` / `introspect` (`prj_EGxNQfAyxwtb6BvCGIYYKreAnOgV`) |
| Connected Git Repository | `SiddharthMuramkar/introspect` (GitHub) |
| Long-lived Staging Branch | `staging` (created from `main` at `2c7589ce9a6ab41013c2703e61e0849d46d27fcb`) |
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
  - `TUTOR_ULTRA_ENABLED` (`1` runs "Show me another way", going over mistakes and extra practice on LithosAI Ultra; any other value or none keeps them on Base; see [ADR-0009](adr/0009-tutor-tier-and-effort-by-turn-kind.md))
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
3. **Staging branch & domain:** `origin/staging` pushed from `origin/main` (`2c7589ce9a6ab41013c2703e61e0849d46d27fcb`). Preview deployment `dpl_B3KQ2GGG89cjKQyN2Q7f3nq7NMUi` built `staging` and aliased `https://introspect-staging.vercel.app`. Unauthenticated request returned HTTP `302` (Deployment Protection active); `vercel curl` bypass request to `/CLAUDE.md` returned HTTP `200`.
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

The weekly workflow runs from `main` using `DRIFT_DATABASE_URL` in the separate main-only `drift-monitor` environment. The credential can read the Staging content reference metadata needed for the report. Keep release publishing and deploy keys in their protected environments.

Run the workflow manually on `main` with issue creation turned off to verify the active release and its captured baselines. The public artifact and scheduled errata issue list official source changes and affected Lessons, Topic Tests and Mock Exams. Run a local dry run with `scripts/drift-monitor.ts` and the same scoped database role to investigate assessment item-level impact privately.
