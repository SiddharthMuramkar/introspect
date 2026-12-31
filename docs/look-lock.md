# Look lock and screenshot checks

The look lock protects the finished interface against accidental visual regressions. CI takes every canonical screenshot listed in `LOOK_LOCK_SCREENSHOT_NAMES` (`src/lib/look-lock/manifest.ts`) at both laptop sizes (**1512×850** and **1728×990**) inside the pinned Linux `amd64` Playwright container image (`mcr.microsoft.com/playwright:v1.66.1-noble`), compares every pixel with **zero tolerance**, and verifies every design token, shared class style, layout width, and outside-token usage count.

Phase 1 runs against an isolated, invented single-course sample in `content/fixtures/look-lock/` (after clearing any non-`ccar-f` `active_release` rows) so real Lessons can be reworded without breaking any single-course picture. Phase 2 publishes and activates the test-only `demo-f` fixture (`content/fixtures/demo-f/`) on row `90` with `live_since` set to the fixed look-lock timestamp to lock all 14 multi-exam captures listed in `LOOK_LOCK_PHASE2_SCREENSHOT_NAMES` (`src/lib/look-lock/manifest.ts`) across Home, `#account-menu`, Course, Mock Exams, About, flat Mock Exam, and multiple-response screens, then deletes `demo-f`'s `active_release` row in `finally`.

## Run locally

Always run the suite through the one local Docker command so font rendering matches CI byte for byte. Direct screenshot runs on macOS are refused.

```bash
# Check screenshots, design tokens, and private-content overlap (against HEAD baselines)
pnpm look:check

# Run the exact PR-equivalent check locally against origin/main (requires GitHub token for issue revision verification)
GITHUB_TOKEN="$(gh auth token)" bash scripts/look-lock.sh check --base-ref origin/main

# Re-capture all reference pictures and design-token snapshot
pnpm look:update
```

By default `scripts/look-lock.sh` connects to local PostgreSQL on `127.0.0.1:5439/introspect_test` (using `--network host` on Linux and `host.docker.internal` on macOS). Override `TEST_DATABASE_URL` or `PLAYWRIGHT_PORT` if needed.

## Change an existing screenshot and allow it in a PR

When a ticket intentionally changes the interface:

1. Verify the screenshot name is listed under `## Screenshots this ticket may change` in the GitHub issue **before the pull request's first commit**. Names added to the issue after the PR's first commit are rejected by CI. If you discover another screenshot must change, stop and report why on the ticket instead of widening the list.
2. Regenerate the reference pictures inside the pinned Linux container:
   ```bash
   pnpm look:update
   ```
3. Add **one new line** per changed screenshot name to `tests/visual/allowed-changes.txt`:
   ```text
   walkthrough-outcome #142
   ```
   - Permission lasts for **one pull request only**. Older lines already on the target branch may stay in the file, but they allow nothing on later PRs.
   - Do **not** skip step 2: CI always fails if the live screenshot is not pixel-identical to the committed file under `tests/visual/baselines/`, even when listed in `allowed-changes.txt`.
4. Commit the updated PNGs under `tests/visual/baselines/` and the new line(s) in `tests/visual/allowed-changes.txt`.
5. After CI finishes, inspect the `look-lock-report` artifact (`index.html`), which shows **Before** (from the PR target branch), **After**, and **Difference** for every changed picture without naming what was meant to change.

## Add a new screenshot

1. List the new screenshot name under `## Screenshots this ticket may change` in the ticket **before the PR's first commit**.
2. Add the name to `LOOK_LOCK_SCREENSHOT_NAMES` in `src/lib/look-lock/manifest.ts`.
3. Capture it in `tests/visual/look-lock.spec.ts` (page screenshots use `captureFullPage`, Lesson/Debrief viewports use `captureViewportPage`, widgets use `captureUnclippedWidget`, Tutor panel uses `captureElement`).
4. Run `pnpm look:update` to generate both `1512x850/<name>.png` and `1728x990/<name>.png`.
5. Add `<name> #<issue>` to `tests/visual/allowed-changes.txt`.

## Add a frozen sample for a new widget kind or state

New widget kinds or isolated interactive states added by later tickets must **not** be added to `content/fixtures/look-lock/`, because adding a Lesson there changes `/course` and `/topics/*` screenshots.

Instead, put the isolated sample fixture under `content/fixtures/look-lock-frozen/<sample>/`:

1. Create a self-contained mini fixture directory under `content/fixtures/look-lock-frozen/<sample>/` (containing its own `release-manifest.yaml`, `syllabus.yaml`, one Lesson, and its widget asset).
2. Wire the frozen sample into the suite in one of two ways:
   - **Declarative single-screenshot sample:** register the sample in `content/fixtures/look-lock-frozen/registry.json` so the visual suite publishes, activates, and captures its opening widget automatically:
     ```json
     {
       "schemaVersion": 1,
       "samples": [
         {
           "id": "my-new-widget",
           "fixtureDir": "my-new-widget",
           "releaseId": "rel-look-lock-frozen-my-new-widget-v1",
           "lessonId": "topic-1-1-lesson-1",
           "widgetSelector": "[data-testid=\"my-new-widget\"]",
           "screenshotName": "my-new-widget"
         }
       ]
     }
     ```
   - **Scripted multi-state sample** (such as `content/fixtures/look-lock-frozen/simulator-rules/`, which captures both `simulator-rules-pass` and `simulator-rules-changed`): publish, activate, interact with, and capture the sample directly in `tests/visual/look-lock.spec.ts` after the main sample Course screenshots finish, then restore the main sample Course release immediately afterward.
   - **The two lab kinds (#138):** the sample Lesson in `content/fixtures/look-lock-frozen/labs/` has one Step per form. Each form has its own capture file in `tests/visual/frozen-labs/`, and `index.ts` there runs them all. A new form adds a Step, a capture file and one line in `index.ts`.
3. Add each new screenshot name to `LOOK_LOCK_SCREENSHOT_NAMES` in `src/lib/look-lock/manifest.ts`.
4. Run `pnpm look:update` and add `<screenshot-name> #<issue>` to `tests/visual/allowed-changes.txt` (with each name listed in the issue before the PR's first commit).

The visual suite activates frozen sample releases only **after** all Course, Topic, Lesson, Topic Test, Mock Exam, and Debrief screenshots have been captured, then immediately restores the main sample Course release. Every fixture under `content/fixtures/look-lock-frozen/` is also scanned by `pnpm look:check-overlap` to ensure zero overlap with private graded items.

## Design token and layout lock

`tests/visual/design-tokens.baseline.json` locks:

- Every `@theme` colour, font, and text size token (plus any `.lesson-page` override block if present).
- Tailwind's built-in spacing, corner radius, and shadow steps.
- The resolved computed style of every shared component class (`.btn-*`, `.panel`, `.tag`, `.choice`, `.field`, `.tab`, `.code-block`, etc.).
- The rendered `.page` width, Lesson column width (`712 px` content / `768 px` outer), and Tutor panel width (`400 px`) at both `1512×850` and `1728×990`.
- Every outside-token text size and colour used in `src/app/` and `src/components/`, with its usage count (fewer uses are fine; new ones or increased counts fail).

On pull requests, CI reads `tests/visual/design-tokens.baseline.json` from the **target branch**, so editing the baseline file in the same PR does not bypass the check. Failures print:

> The look is finished. Undo this change.

### Deliberate, issue-verified design-token migrations

Normal feature and bug-fix PRs cannot override the design token lock. For an intentional palette or token migration approved on a GitHub issue before implementation begins, `checkDesignTokensForPr` supports a single-PR migration marker:

1. **Before the PR's first commit**, add a `## Design token migration` section to the GitHub issue naming the exact 40-character commit SHA of the PR target branch (`fromBaseSha`). Edits made after the PR's first commit are rejected via issue revision history verification.
2. Commit `tests/visual/design-token-migration.json` with `{ "schemaVersion": 1, "issueNumber": <N>, "fromBaseSha": "<40-char-sha>" }`.
3. Regenerate `tests/visual/design-tokens.baseline.json` (and allowed screenshots) via `pnpm look:update`.
4. Even during an authorized token migration, **`layoutGeometry` remains strictly locked** against the target branch (`pageWidth`, `pageInnerWidth`, `lessonColumnOuterWidth`, `lessonColumnContentWidth`, `tutorWidth`), and every migrated token, shared class style, and outside-token count must match HEAD's `tests/visual/design-tokens.baseline.json` exactly.
5. Once merged, `main` advances past `fromBaseSha`, so the migration marker automatically becomes inert for all subsequent PRs.
