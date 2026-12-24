import path from 'node:path';
import { expect, test } from '@playwright/test';
import { publishRelease, activateRelease } from '@/lib/content/release-cli';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-m1-v1';
const E2E_NAMESPACE = 'ns-e2e-m1-v1';

test.describe('Production Lesson Workspace (/lessons/[lessonId])', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
  });

  test('redirects signed-out visitors to /sign-in with internal returnTo', async ({ request }) => {
    const res = await request.get('/lessons/topic-1-3-lesson-3', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(res.status());
    const location = res.headers()['location'] ?? '';
    expect(location).toContain('/sign-in?returnTo=');
    expect(decodeURIComponent(location)).toContain('/lessons/topic-1-3-lesson-3');
  });

  test('streams live Tutor with immediate reasoning status, still-working notice, Stop fencing, safe retry, XSS-safe [n] citation inspector, beat progression & cross-reload resume', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_lesson_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');

    // 1. Authenticate test learner via non-production test-session endpoint
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status, body: await res.json() };
    }, learnerKey);
    expect(authRes.status).toBe(200);

    // 2. Register deterministic Pinecone + LithosAI adapters in the running test server
    const adapterRes = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks: [
            {
              id: 'agent-sdk/hooks#outputs#000',
              chunkText:
                'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to block refunds over $500. Untrusted literal check: <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
              headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              docVersion: '2026-12-23',
            },
            {
              id: 'agent-sdk/hooks#how-hooks-work#000',
              chunkText: 'Unallowlisted domain MUST be rejected.',
              headingPath: 'Fake > Hooks',
              sectionKey: 'agent-sdk/hooks#how-hooks-work',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Evil Blog',
              citationUrl: 'https://evil-untrusted.example/hooks',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            // Turn 1: slow reply matched specifically to the slow reasoning check prompt
            {
              matchUserText: 'slow reasoning check',
              content: 'SHOULD_BE_STOPPED_BEFORE_COMMIT',
              reasoning: 'SECRET_E2E_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 8_000,
            },
            // Turn 2 (Attempt 1): length-stopped reply to trigger safe Retry reply UI
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content: 'Truncated partial reply...',
              finishReason: 'length',
              delayMs: 50,
            },
            // Turn 2 (Retry): grounded reply with [1] citation + XSS probe + markdown link probe
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content:
                'Deterministic PreToolUse hooks return `permissionDecision: "deny"` [1]. Raw probe: <img src=x onerror="window.__xss=3"> and [click evil](https://evil.example/phish).',
              reasoning: 'SECRET_RETRY_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 50,
            },
          ],
        }),
      });
      return { status: res.status };
    }, E2E_NAMESPACE);
    expect(adapterRes.status).toBe(200);

    // 3. Open production Lesson route (with deterministic 250ms stillWorkingMs test hook)
    await page.goto('/lessons/topic-1-3-lesson-3?stillWorkingMs=250');

    // Verify slim h-14 TopNav chrome, zero model/effort toggles, zero sidebars, zero horizontal overflow
    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    expect(Math.round(headerBox!.height)).toBe(56);
    await expect(page.locator('aside')).toHaveCount(0);
    await expect(page.locator('select')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'Multi-Tool Support Agent'
    );
    await expect(page.getByTestId('beat-indicator')).toContainText('Beat 1 of 4');
    await expect(page.getByTestId('complete-lesson-button')).toBeDisabled();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // 4. Send Turn 1 (slow) -> immediate reasoning status -> still-working notice -> Stop!
    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Walk me through a slow reasoning check');
    const [slowTurnRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    const slowTurnId = slowTurnRequest.postDataJSON().logicalTurnId;
    expect(slowTurnId).toEqual(expect.any(String));

    await expect(page.getByTestId('tutor-reasoning-status')).toContainText(
      'Tutor is reasoning'
    );
    await expect(page.getByTestId('tutor-still-working')).toContainText('Still working', {
      timeout: 3_000,
    });

    const stopButton = page.getByTestId('tutor-stop-button');
    await expect(stopButton).toBeVisible();
    const [stopRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor/stop'),
      stopButton.click(),
    ]);
    expect(stopRequest.postDataJSON().logicalTurnId).toBe(slowTurnId);

    await expect(page.getByTestId('tutor-status-notice')).toContainText('Reply stopped.');
    await expect(page.getByText('SHOULD_BE_STOPPED_BEFORE_COMMIT')).toHaveCount(0);
    await expect(page.getByText('SECRET_E2E_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // 5. Send Turn 2 (length-stopped) -> verify Retry reply control -> retry without duplicating user msg!
    await composer.fill('Explain PreToolUse permissionDecision deny.');
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('incomplete-reply-banner')).toBeVisible({ timeout: 5_000 });
    const retryBtn = page.getByTestId('retry-reply-button');
    await expect(retryBtn).toBeVisible();
    await retryBtn.click();

    await expect(page.getByTestId('message-assistant')).toContainText(
      'Deterministic PreToolUse hooks return',
      { timeout: 5_000 }
    );
    await expect(page.getByTestId('incomplete-reply-banner')).toHaveCount(0);

    // Verify user message was NOT duplicated on retry (exact count = 1!)
    await expect(page.getByTestId('message-user')).toHaveCount(1);
    await expect(page.getByText('SECRET_RETRY_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // 6. Click [1] citation pill -> verify official source inspector & XSS-safe untrusted rendering!
    const citationPill = page
      .getByTestId('message-assistant')
      .locator('button.citation-pill[data-citation-index="1"]');
    await expect(citationPill).toBeVisible();
    await citationPill.click();

    const sourceCard = page.locator('#source-card');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Claude Agent SDK — Hooks');
    await expect(sourceCard).toContainText('Claude Agent SDK Hooks > Hook Outputs');
    await expect(sourceCard.getByTestId('source-card-corpus-version')).toContainText('2026-12-23');
    await expect(sourceCard.getByTestId('source-card-url')).toContainText(
      'https://code.claude.com/docs/en/agent-sdk/hooks#outputs'
    );
    await expect(sourceCard.getByTestId('source-card-excerpt')).toContainText(
      'block refunds over $500'
    );

    // Verify ZERO XSS execution, ZERO injected <img>/<script> elements, ZERO raw links to evil.example!
    const securityAudit = await page.evaluate(() => {
      const prose = document.querySelector('.prose-tutor');
      const card = document.querySelector('#source-card');
      return {
        xssGlobal: (window as unknown as Record<string, unknown>).__xss ?? null,
        proseScripts: prose?.querySelectorAll('script').length ?? 0,
        proseImgs: prose?.querySelectorAll('img').length ?? 0,
        proseAnchors: prose?.querySelectorAll('a').length ?? 0,
        cardScripts: card?.querySelectorAll('script').length ?? 0,
        cardImgs: card?.querySelectorAll('img').length ?? 0,
      };
    });
    expect(securityAudit).toEqual({
      xssGlobal: null,
      proseScripts: 0,
      proseImgs: 0,
      proseAnchors: 0,
      cardScripts: 0,
      cardImgs: 0,
    });

    // Close source card popover
    await page.keyboard.press('Escape');

    // 7. Beat progression: advance beat 1 -> skip beat 2 -> add follow-up -> advance beat 3 -> complete at closing beat 4!
    await page.getByTestId('advance-beat-button').click();
    await expect(page.getByTestId('beat-indicator')).toContainText('Beat 2 of 4');
    await expect(page.getByTestId('completed-beats-count')).toContainText('Completed: 1');
    await expect(page.getByTestId('complete-lesson-button')).toBeDisabled();

    await page.getByTestId('skip-beat-button').click();
    await expect(page.getByTestId('beat-indicator')).toContainText('Beat 3 of 4');
    await expect(page.getByTestId('skipped-beats-count')).toContainText('Skipped: 1');

    await page.getByTestId('toggle-followup-button').click();
    await page.locator('#followup-note-input').fill('Revisit PostToolUse schema normalization');
    await page.getByTestId('save-followup-submit').click();
    await expect(page.getByTestId('followups-count')).toContainText('Follow-ups: 1');

    await page.getByTestId('advance-beat-button').click();
    await expect(page.getByTestId('beat-indicator')).toContainText('Beat 4 of 4');

    const completeBtn = page.getByTestId('complete-lesson-button');
    await expect(completeBtn).toBeEnabled();
    await completeBtn.click();
    await expect(page.getByTestId('beat-indicator')).toContainText('Completed');

    // 8. Full page reload -> proves cross-reload resume of messages, progress & verified [n] citations!
    await page.reload();
    await expect(page.getByTestId('beat-indicator')).toContainText('Beat 4 of 4');
    await expect(page.getByTestId('beat-indicator')).toContainText('Completed');
    await expect(page.getByTestId('skipped-beats-count')).toContainText('Skipped: 1');
    await expect(page.getByTestId('followups-count')).toContainText('Follow-ups: 1');
    await expect(page.getByTestId('message-user')).toHaveCount(1);
    await expect(page.getByTestId('message-assistant')).toContainText(
      'Deterministic PreToolUse hooks return'
    );

    const overflowAfter = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflowAfter).toBeLessThanOrEqual(1);
  });
});
