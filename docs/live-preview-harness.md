# Live Preview benchmark and acceptance

Run these checks against the configured Staging HTTPS origin after the candidate Course release becomes active. Record the deployed commit and content release ID with both reports. Keep the candidate deployment and active release fixed until both runs finish.

Provision four distinct controlled and verified WorkOS Staging learners (three for the 64-turn full benchmark plus one for acceptance; a fifth gives isolation checks a dedicated identity, or Learner B/C can serve as acceptance secondary after the benchmark finishes). Each workload learner needs a fresh rolling 24-hour quota window and exclusive use for the run. The limits of that window are in `DEFAULT_TUTOR_QUOTA_CONFIG` in `src/lib/limits/quotas.ts`.

| Learner | Usage |
| --- | --- |
| A (`PREVIEW_PRIMARY_*`) | Benchmark primary needs capacity for up to 22 starts, covering Lesson turns 1–20, the model-policy probe, and the post-idle turn |
| B (`PREVIEW_SECONDARY_*`) | Benchmark secondary needs capacity for 24 starts in its own Debrief session, covering 12 Debrief turns and 12 ungraded Drill turns (or Lesson turns 21–40 in `--lesson-only` mode) |
| C (`PREVIEW_TERTIARY_*`) | Benchmark tertiary needs capacity for 20 starts in its own Lesson session, covering Lesson turns 21–40 in full 64-turn mode so no learner sends more than 24 messages |
| D | Acceptance primary for the 24 scripted cases and their shared session state; B or C can serve as acceptance secondary for isolation probes after the benchmark finishes. |

Load `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `PREVIEW_PRIMARY_EMAIL`, `PREVIEW_PRIMARY_PASSWORD`, `PREVIEW_SECONDARY_EMAIL`, `PREVIEW_SECONDARY_PASSWORD`, `PREVIEW_TERTIARY_EMAIL`, and `PREVIEW_TERTIARY_PASSWORD` from the authorized Staging secret store (`PREVIEW_TERTIARY_*` may be omitted for `--lesson-only` runs). The password pairs let the scripts refresh WorkOS access during the run. Clear inherited `PREVIEW_*_AUTH_HEADER` and `PREVIEW_*_BEARER_TOKEN` values when using password pairs because static auth takes precedence. Load `VERCEL_PROTECTION_BYPASS` where deployment protection requires it.

With A, B, and C loaded as primary, secondary, and tertiary, run the full 64-turn benchmark (40 Lesson + 12 Debrief + 12 Drill). Both scripts accept `--exam <code>` (default `ccar-f`) and print the active Exam in their JSON and Markdown reports.

```sh
pnpm exec tsx scripts/verify-preview-benchmark.ts \
  --exam ccar-f \
  --base-url "${APP_ORIGIN:?Set the configured Staging origin}" \
  --lesson-id topic-1-3-lesson-3 --topic-test-form-id tt-1-3-end \
  --out-json /tmp/introspect-preview-benchmark.json \
  --out-md /tmp/introspect-preview-benchmark.md
```

Both scripts accept a deployment with `TUTOR_ULTRA_ENABLED` off or on. Lesson turns must report Base with effort `none`. Debrief and Drill turns must report effort `low`, all on Base or all on Ultra. A run that mixes the two fails, because the setting changed in the middle. The report names the state it saw in `observedUltraSetting`. To compare both states with each other, use the Staging check in [`docs/staging.md`](staging.md#7-check-ultra-on-staging-157).

After the benchmark finishes, load D and C (or B) as primary and secondary in a separate invocation and run acceptance. Keep other requests off the target during the benchmark's idle period.

```sh
pnpm exec tsx scripts/verify-preview-acceptance.ts \
  --exam ccar-f \
  --base-url "${APP_ORIGIN:?Set the configured Staging origin}" \
  --lesson-id topic-1-3-lesson-3 --topic-test-form-id tt-1-3-end --mock-form-id mock-exam-1 \
  --out-json /tmp/introspect-preview-acceptance.json \
  --out-md /tmp/introspect-preview-acceptance.md
```

### Multi-exam targeting (`--exam <code>`)

- Omitting `--exam` defaults to `ccar-f` and preserves Architect Foundations' 64-turn benchmark and 24-case acceptance catalog unchanged.
- Non-Architect runs forward `?exam=<code>` on Course Home (`/api/course/home`), Mocks (`/api/mocks`), Lesson session (`/api/lesson/session`), `/course`, and `/lessons/<lessonId>` requests, and send `exam: <code>` on every Lesson-scoped mutation (`POST /api/tutor`, `POST /api/lesson/progress`, `POST /api/a2ui/rpc`, `PATCH /api/a2ui/surfaces/[surfaceId]/state`) so Shared Lessons never silently test another Course.
- Target discovery reads only the named Exam's active release and selects registered Exam-specific benchmark turn sets or acceptance catalogs. Unknown Exams, missing Lesson/Topic Test/Mock Exam targets, or non-Architect Exams without a registered benchmark or acceptance set fail immediately rather than falling back silently.

Each script issues Tutor requests sequentially and paces live request starts per identity. The server applies its rolling caps on turns and completion tokens and shared daily and monthly spend caps. A quota rejection or incomplete stream in the benchmark fails the gate. An interrupted run can consume part of the rolling quota. For a rerun, use a fresh benchmark pair or verify enough capacity has returned for both learners. The idle report records known quota rejection codes and retry delays alongside the health and session-resume results. Live idle wake uses at least 305 seconds. Keep test adapters disabled on the deployment and retain the redacted reports with the release evidence.
