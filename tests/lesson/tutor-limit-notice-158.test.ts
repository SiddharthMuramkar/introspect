import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import { extractDegradationNotice } from '@/lib/a2ui/workspace-client';

const STILL_WORKS =
  'Interactive activities, topic tests, mock exams, saved work, and your results remain available.';

describe('#158 the words of each Tutor limit notice', () => {
  const prevTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'Asia/Kolkata';
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(() => {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  });

  function render(input: {
    now: string;
    code: string;
    error: string;
    retryAt: string;
    degradationMode?: string;
  }): { title: string; body: string; html: string } {
    vi.useFakeTimers({ now: new Date(input.now) });
    const notice = extractDegradationNotice({
      degradationMode: input.degradationMode ?? 'quota_exceeded',
      code: input.code,
      error: input.error,
      retryAt: input.retryAt,
      retryAfterSeconds: Math.ceil((Date.parse(input.retryAt) - Date.parse(input.now)) / 1000),
    });
    const html = renderToStaticMarkup(
      React.createElement(DegradationNotice, { ...notice!, onDismiss: () => {} })
    );
    const read = (testId: string) =>
      (html.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`))?.[1] ?? '').replaceAll(
        '&#x27;',
        "'"
      );
    return {
      title: read('degradation-notice-title'),
      body: read('degradation-notice-body'),
      html,
    };
  }

  const messages = {
    code: 'DAILY_LOGICAL_TURNS_EXCEEDED',
    error: "You've used today's 100 Tutor messages.",
  };

  it('100 messages: gives the local time, rounded up to the next full minute', () => {
    expect(
      render({ ...messages, now: '2026-12-28T08:00:00Z', retryAt: '2026-12-28T16:09:00.001Z' })
    ).toMatchObject({
      title: 'Tutor usage limit reached',
      body: `You've used today's 100 Tutor messages. You can ask again at 9:40 PM. ${STILL_WORKS}`,
    });
    expect(
      render({ ...messages, now: '2026-12-28T08:00:00Z', retryAt: '2026-12-28T16:10:00Z' }).body
    ).toContain('You can ask again at 9:40 PM.');
  });

  it('says tomorrow on the next local day, and the date after that', () => {
    expect(
      render({ ...messages, now: '2026-12-28T08:00:00Z', retryAt: '2026-12-29T04:10:00Z' }).body
    ).toContain('You can ask again tomorrow at 9:40 AM.');
    // 11:59:30 PM tomorrow rounds up into the day after
    expect(
      render({ ...messages, now: '2026-12-28T08:00:00Z', retryAt: '2026-12-29T18:29:30Z' }).body
    ).toContain('You can ask again on Dec 30 at 12:00 AM.');
  });

  it('output: names the long replies', () => {
    expect(
      render({
        now: '2026-12-28T08:00:00Z',
        code: 'DAILY_COMPLETION_TOKENS_EXCEEDED',
        error: "You've had many long Tutor replies today.",
        retryAt: '2026-12-28T16:10:00Z',
      })
    ).toMatchObject({
      title: 'Tutor usage limit reached',
      body: `You've had many long Tutor replies today. You can ask again at 9:40 PM. ${STILL_WORKS}`,
    });
  });

  it('five a minute: counts seconds, and leaves out what still works', () => {
    const wait = {
      code: 'STARTS_PER_MINUTE_EXCEEDED',
      error: "You've asked 5 times in one minute.",
      now: '2026-12-28T08:00:00Z',
    };
    const { title, body, html } = render({ ...wait, retryAt: '2026-12-28T08:00:24Z' });
    expect(title).toBe('Short wait');
    expect(body).toBe("You've asked 5 times in one minute. You can ask again in 24 seconds.");
    // The visible seconds tick, so screen readers get a sentence of their own that stays the same
    expect(html).toMatch(/aria-hidden="true"[^>]*data-testid="degradation-notice-body"/);
    expect(html).toMatch(/class="sr-only"[^>]*>[^<]*You can ask again in 24 seconds\.</);
    expect(render({ ...wait, retryAt: '2026-12-28T08:00:01Z' }).body).toContain('in 1 second.');
  });

  it('shared caps: say when the Tutor is back', () => {
    expect(
      render({
        now: '2026-12-27T20:00:00Z',
        degradationMode: 'spend_cap_reached',
        code: 'AGGREGATE_DAILY_SPEND_CAP_REACHED',
        error: "The Tutor has reached today's limit for everyone.",
        retryAt: '2026-12-28T00:00:00Z',
      })
    ).toMatchObject({
      title: 'Live Tutor temporarily paused',
      body: `The Tutor has reached today's limit for everyone. It's back at 5:30 AM. ${STILL_WORKS}`,
    });
    expect(
      render({
        now: '2026-12-28T08:00:00Z',
        degradationMode: 'spend_cap_reached',
        code: 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED',
        error: "The Tutor has reached this month's limit for everyone.",
        retryAt: '2027-01-01T00:00:00Z',
      })
    ).toMatchObject({
      title: 'Live Tutor temporarily paused',
      body: `The Tutor has reached this month's limit for everyone. It's back on Jan 1 at 5:30 AM. ${STILL_WORKS}`,
    });
  });
});
