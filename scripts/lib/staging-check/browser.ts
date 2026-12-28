import type { Browser, Page, Response as PageResponse } from '@playwright/test';
import { PreviewHttpClient, type ParsedTutorTurnResult, type SecretScrubber } from '../preview-harness';
import { readTurnFacts, type ViewDriver } from './runner';

export interface ViewBrowserOptions {
  browser: Browser;
  baseUrl: string;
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
  return new RecordedClient({ baseUrl, scrubber, auth: null }).streamTutorTurn({});
}

declare global {
  interface Window {
    __viewOnScreenMs?: number | null;
  }
}

/**
 * Times, inside the page, from the press until a view that wasn't there before is in sight.
 * IntersectionObserver also respects the scrolling pane around the view, so a view below the fold
 * or in a hidden tab does not count.
 */
async function watchForNewView(page: Page): Promise<void> {
  // tsx wraps named functions in a helper that exists only in Node, so the page needs a stand-in.
  await page.evaluate('globalThis.__name ??= (fn) => fn');
  await page.evaluate(() => {
    const selector = '.a2ui-surface[data-surface-id]';
    const idOf = (el: Element) => el.getAttribute('data-surface-id');
    const known = new Set([...document.querySelectorAll(selector)].map(idOf));
    const watched = new WeakSet<Element>();
    window.__viewOnScreenMs = null;
    let pressedAt: number | null = null;
    document.addEventListener('click', () => (pressedAt ??= performance.now()), {
      capture: true,
      once: true,
    });
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { intersectionRect, boundingClientRect } of entries) {
          const enough = Math.min(100, boundingClientRect.height);
          if (enough < 20 || intersectionRect.height < enough || pressedAt === null) continue;
          window.__viewOnScreenMs ??= Math.round(performance.now() - pressedAt);
        }
      },
      { threshold: Array.from({ length: 21 }, (_, i) => i / 20) }
    );
    const look = () => {
      if (window.__viewOnScreenMs !== null) return observer.disconnect();
      for (const el of document.querySelectorAll(selector)) {
        if (known.has(idOf(el)) || watched.has(el)) continue;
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

    return {
      async runTurn(turn) {
        let press;
        if (turn.kind === 'show_another_way') {
          await page.goto(`/lessons/${encodeURIComponent(turn.lessonId)}`);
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

        const replied = page.waitForResponse(
          (r) => new URL(r.url()).pathname === '/api/tutor' && r.request().method() === 'POST',
          { timeout: TURN_TIMEOUT_MS }
        );
        await press.click();
        const response = await replied;
        await response.finished();
        const parsed = await parsePageResponse(response, options);

        if (parsed.a2uiParts.length > 0) {
          await page
            .waitForFunction(() => window.__viewOnScreenMs !== null, undefined, { timeout: VIEW_GRACE_MS })
            .catch(() => {});
        }
        const viewOnScreenMs = await page.evaluate(() => window.__viewOnScreenMs ?? null);
        return { ...readTurnFacts(parsed), viewOnScreenMs };
      },
      close: () => context.close(),
    };
  } catch (err) {
    await context.close();
    throw err;
  }
}
