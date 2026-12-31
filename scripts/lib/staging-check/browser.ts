import type { Browser, Page, Response as PageResponse } from '@playwright/test';
import type { ExamCode } from '../../../src/lib/content/exam-registry';
import { parseExamOption } from '../exam-cli';
import { PreviewHttpClient, type ParsedTutorTurnResult, type SecretScrubber } from '../preview-harness';
import { readTurnFacts, type ViewDriver } from './runner';

export interface ViewBrowserOptions {
  browser: Browser;
  baseUrl: string;
  exam?: ExamCode;
  bypassToken?: string;
  scrubber: SecretScrubber;
  signIn: (page: Page) => Promise<void>;
}

const LAPTOP = { width: 1512, height: 850 };
const TURN_TIMEOUT_MS = 150_000;
/** A view that isn't in sight this long after the reply ended was never brought into view. */
const VIEW_GRACE_MS = 10_000;

export function signInFields(page: Page) {
  return {
    email: page.locator('#email'),
    password: page.locator('#current-password'),
    submit: page.locator('form:has(#current-password) button[type=submit]'),
  };
}

/** Signs in through the page a Learner uses, so the browser holds a normal session cookie. */
export async function signInWithPassword(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/sign-in');
  const fields = signInFields(page);
  await fields.email.fill(email);
  await fields.password.fill(password);
  await fields.submit.click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
}

/** Reads a reply that the page received with the same parser as direct API calls. */
async function parsePageResponse(
  response: PageResponse,
  options: ViewBrowserOptions
): Promise<ParsedTutorTurnResult> {
  const body = await response.body();
  const recorded = new Response(new Uint8Array(body), {
    status: response.status(),
    headers: response.headers(),
  });
  class RecordedClient extends PreviewHttpClient {
    override async rawFetch(): Promise<Response> {
      return recorded;
    }
  }
  const { baseUrl, scrubber } = options;
  const exam = parseExamOption(options.exam);
  return new RecordedClient({ baseUrl, exam, scrubber, auth: null }).streamTutorTurn({});
}

declare global {
  interface Window {
    __viewTimesMs?: Record<string, number>;
    __stopWatchingViews?: () => void;
  }
}

/**
 * Times, inside the page, from the press until each newly mounted view is in sight, keyed by its
 * surfaceId. Matching against the surfaceIds that this turn's response emitted ensures an
 * already-existing surface that finishes hydrating after the click can never be mistaken for the
 * new view. IntersectionObserver also respects the scrolling pane around the view, so a view below
 * the fold or in a hidden tab does not count.
 */
async function watchForNewView(page: Page): Promise<void> {
  // tsx wraps named functions in a helper that exists only in Node, so the page needs a stand-in.
  await page.evaluate('globalThis.__name ??= (fn) => fn');
  await page.evaluate(() => {
    window.__stopWatchingViews?.();
    const selector = '.a2ui-surface[data-surface-id]';
    const minimumHeight = 20;
    const idOf = (el: Element) => el.getAttribute('data-surface-id');
    const known = new Set([...document.querySelectorAll(selector)].map(idOf));
    const watched = new WeakSet<Element>();
    const times: Record<string, number> = {};
    window.__viewTimesMs = times;
    let pressedAt: number | null = null;
    let stopped = false;
    const onClick = () => {
      pressedAt ??= performance.now();
    };
    document.addEventListener('click', onClick, { capture: true, once: true });
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRect, boundingClientRect } of entries) {
          const enough = Math.min(100, boundingClientRect.height);
          if (enough < minimumHeight || intersectionRect.height < enough || pressedAt === null) continue;
          const id = idOf(target);
          if (id && times[id] === undefined) {
            times[id] = Math.round(performance.now() - pressedAt);
          }
        }
      },
      { threshold: Array.from({ length: 21 }, (_, i) => i / 20) }
    );
    window.__stopWatchingViews = () => {
      stopped = true;
      document.removeEventListener('click', onClick, { capture: true });
      observer.disconnect();
    };
    const look = () => {
      if (stopped) return;
      for (const el of document.querySelectorAll(selector)) {
        if (known.has(idOf(el)) || watched.has(el)) continue;
        // The surface wrapper can mount empty. A zero-area target already fully intersecting the
        // pane may never cross a threshold when its content loads.
        if (el.getBoundingClientRect().height < minimumHeight) continue;
        watched.add(el);
        observer.observe(el);
      }
      requestAnimationFrame(look);
    };
    look();
  });
}

export async function openViewBrowser(options: ViewBrowserOptions): Promise<ViewDriver> {
  const context = await options.browser.newContext({ baseURL: options.baseUrl, viewport: LAPTOP });
  try {
    if (options.bypassToken) {
      // Asks for a cookie, so the token goes to this site only and never to other hosts the page loads.
      await context.request.get('/', {
        headers: {
          'x-vercel-protection-bypass': options.bypassToken,
          'x-vercel-set-bypass-cookie': 'true',
        },
        maxRedirects: 0,
      });
    }
    const page = await context.newPage();
    await options.signIn(page);
    const exam = parseExamOption(options.exam);

    return {
      async runTurn(turn) {
        let press;
        if (turn.kind === 'show_another_way') {
          await page.goto(
            `/lessons/${encodeURIComponent(turn.lessonId)}?exam=${encodeURIComponent(exam)}`
          );
          press = page.getByTestId('show-another-way-button');
        } else {
          await page.goto(`/attempts/${encodeURIComponent(turn.attemptId)}/debrief`);
          await page.locator('#debrief-tutor-composer').fill(turn.prompt);
          press = page.getByTestId('tutor-send-button');
        }
        // A trial click waits until the button is ready, so the clock starts on a page at rest.
        await press.click({ trial: true });
        await turn.beforePress();
        await watchForNewView(page);
        try {
          const replied = page.waitForResponse(
            (r) => new URL(r.url()).pathname === '/api/tutor' && r.request().method() === 'POST',
            { timeout: TURN_TIMEOUT_MS }
          );
          await press.click();
          const response = await replied;
          await response.finished();
          const parsed = await parsePageResponse(response, options);

          const emittedIds = [...new Set(parsed.a2uiParts.map((part) => part.surfaceId))];
          let viewOnScreenMs: number | null = null;
          if (emittedIds.length > 0) {
            await page
              .waitForFunction(
                (ids: string[]) => ids.some((id) => window.__viewTimesMs?.[id] !== undefined),
                emittedIds,
                { timeout: VIEW_GRACE_MS }
              )
              .catch(() => {});
            viewOnScreenMs = await page.evaluate((ids: string[]) => {
              const seen = ids
                .map((id) => window.__viewTimesMs?.[id])
                .filter((ms): ms is number => typeof ms === 'number');
              return seen.length > 0 ? Math.min(...seen) : null;
            }, emittedIds);
          }
          return { ...readTurnFacts(parsed), viewOnScreenMs };
        } finally {
          await page.evaluate(() => window.__stopWatchingViews?.()).catch(() => {});
        }
      },
      close: () => context.close(),
    };
  } catch (err) {
    await context.close();
    throw err;
  }
}
