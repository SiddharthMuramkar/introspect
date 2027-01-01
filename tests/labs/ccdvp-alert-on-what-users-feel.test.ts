import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Ticket #276: every combination of the two labs of `ccdvp-alert-on-what-users-feel`.
 *   - Step 3 (`ccdvp_alert_page_or_ticket_lab`): 3 x 2 = 6
 *   - Step 4 (`ccdvp_alert_split_bill_lab`): 3 x 3 = 9
 * The numbers on screen are worked out here from the story in the tutor notes.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ALERT_LAB = 'ccdvp_alert_page_or_ticket_lab';
const BILL_LAB = 'ccdvp_alert_split_bill_lab';

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-p/assets/ccdvp-monitoring/${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

function open(assetId: string): Player {
  return createLabPlayer(readAsset(assetId)) as unknown as Player;
}

function run(assetId: string, settings: Record<string, string>, guess: string) {
  const player = open(assetId);
  player.act({ type: 'run' }, { settings, guess });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

/** Runs each pair of settings and returns the pairs that reach the goal. */
function expectMarks(
  assetId: string,
  guess: string,
  cases: ReadonlyArray<readonly [Record<string, string>, Record<string, boolean>]>
): string[] {
  const goals: string[] = [];
  for (const [settings, marks] of cases) {
    const key = Object.values(settings).join('|');
    const result = run(assetId, settings, guess);
    for (const [row, right] of Object.entries(marks)) {
      expect(result.rows[row].right, `${key} ${row}`).toBe(right);
    }
    const right = Object.values(marks).filter(Boolean).length;
    expect(result.line, key).toMatch(new RegExp(`^${right} of 3 `));
    expect(result.goalReached, key).toBe(right === 3);
    if (result.goalReached) goals.push(key);
  }
  return goals;
}

describe('Set an alert that rings for the right thing: QA dry runs (#276)', () => {
  it.each([ALERT_LAB, BILL_LAB])('%s passes the dry run', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('Step 3: wake somebody, or write a ticket (6 combinations)', () => {
  const WAKE = ['each_chat', 'one_hour', 'no_wake'] as const;
  const TICKET = ['no_ticket', 'three_days'] as const;

  const PERIOD_DAYS = 28;
  const ALLOWED = 1_000 * PERIOD_DAYS * 0.02;
  const HOUR_LIMIT = 12;
  const THREE_DAY_LIMIT = 60;
  const BROKEN_PER_HOUR = 42;
  const BROKEN_HOURS = 3;
  /** Bad chats on each of the ten days of the slow decline. */
  const DECLINE = Array.from({ length: 10 }, (_, day) => 14 + 4 * day);
  const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
  const lastThree = (day: number) => sum(DECLINE.slice(Math.max(0, day - 3), day));
  const ticketDay = DECLINE.findIndex((_, i) => lastThree(i + 1) > THREE_DAY_LIMIT) + 1;

  const CASES = WAKE.flatMap((wake_rule) =>
    TICKET.map(
      (ticket_rule) =>
        [
          { wake_rule, ticket_rule },
          {
            one_refusal: wake_rule !== 'each_chat',
            broken_evening: wake_rule === 'one_hour',
            slow_decline: ticket_rule === 'three_days',
          },
        ] as const
    )
  );

  it('opens with an alert for each bad chat, and no case goes right', () => {
    const opening = { wake_rule: 'each_chat', ticket_rule: 'no_ticket' };
    expect(open(ALERT_LAB).draft.settings).toEqual(opening);
    expect(run(ALERT_LAB, opening, 'all_three').line).toBe('0 of 3 right.');
  });

  it('marks all 6 combinations, and just one reaches the goal', () => {
    expect(CASES).toHaveLength(6);
    expect(expectMarks(ALERT_LAB, 'one_or_two', CASES)).toEqual(['one_hour|three_days']);
  });

  it('shows the numbers that follow from the goal of 98%', () => {
    expect(ALLOWED).toBe(560);
    for (const [settings] of CASES) {
      const { rows } = run(ALERT_LAB, settings, 'one_or_two');
      const evening = rows.broken_evening.text;
      const decline = rows.slow_decline.text;

      if (settings.wake_rule === 'one_hour') {
        const minutes = Math.round((HOUR_LIMIT / BROKEN_PER_HOUR) * 60);
        expect(evening).toContain(`after ${minutes} minutes, at the ${HOUR_LIMIT}th bad chat`);
      } else {
        expect(evening).toContain(`${BROKEN_PER_HOUR * BROKEN_HOURS}`);
      }

      if (settings.ticket_rule === 'three_days') {
        const left = ALLOWED - sum(DECLINE.slice(0, ticketDay));
        expect(decline).toContain(
          `On day ${ticketDay}, the last three days have ${lastThree(ticketDay)} bad chats.`
        );
        expect(decline).toContain(`${left} misses are left`);
      } else {
        expect(decline).toContain(`${sum(DECLINE)}`);
      }
    }
  });

  it('gives both rules the burn rate that the win names', () => {
    const allowedPerHour = ALLOWED / (PERIOD_DAYS * 24);
    expect(HOUR_LIMIT / allowedPerHour).toBeCloseTo(14.4);
    expect(THREE_DAY_LIMIT / 3 / (ALLOWED / PERIOD_DAYS)).toBe(1);
    expect(Math.round(ALLOWED / HOUR_LIMIT / 24)).toBe(2);
    const win = run(ALERT_LAB, { wake_rule: 'one_hour', ticket_rule: 'three_days' }, 'all_three');
    expect(win.note).toMatch(/about 14.*last two days.*it's 1/);
    // The slow decline never comes near the hourly limit, and 60 chats an hour are the busiest hour.
    expect((Math.max(...DECLINE) / 1_000) * 60).toBeLessThanOrEqual(5);
  });
});

describe('Step 4: split the bill (9 combinations)', () => {
  const SPLIT = ['no_split', 'by_feature', 'by_key'] as const;
  const SHOWS = ['cost_total', 'per_request', 'token_kinds'] as const;

  // Claude Sonnet 5.6, dollars per million tokens, read on the prompt caching page on 2027-01-01.
  const PRICE = { input: 2, write: 2.5, read: 0.1, output: 10 };
  const mail = (start: 'read' | 'write') =>
    (20_000 * PRICE[start] + 520 * PRICE.input + 1_200 * PRICE.output) / 1_000_000;
  const MONTHS = {
    last: { website: 10_000 * 0.01, mails: 1_000 * mail('read'), partner: 1_000 * 0.01 },
    now: { website: 20_000 * 0.01, mails: 1_000 * mail('write'), partner: 1_090 * 0.01 },
  };
  type Part = keyof typeof MONTHS.last;
  const month = (when: keyof typeof MONTHS, ...parts: Part[]) =>
    `$${Math.round(parts.reduce((a, part) => a + MONTHS[when][part] * 30, 0)).toLocaleString('en-US')}`;
  const rise = (part: Part) => Math.round((MONTHS.now[part] / MONTHS.last[part] - 1) * 100);

  const CASES = SPLIT.flatMap((split_by) =>
    SHOWS.map(
      (chart_shows) =>
        [
          { split_by, chart_shows },
          {
            campaign: split_by !== 'no_split' && chart_shows !== 'cost_total',
            broken_cache: split_by !== 'no_split' && chart_shows === 'token_kinds',
            stolen_key: split_by === 'by_key' && chart_shows !== 'cost_total',
          },
        ] as const
    )
  );

  it('opens with one total, and it shows no cause', () => {
    const opening = { split_by: 'no_split', chart_shows: 'cost_total' };
    expect(open(BILL_LAB).draft.settings).toEqual(opening);
    expect(run(BILL_LAB, opening, 'none_shown').line).toBe('0 of 3 causes.');
  });

  it('marks all 9 combinations, and just one reaches the goal', () => {
    expect(CASES).toHaveLength(9);
    expect(expectMarks(BILL_LAB, 'one_or_two', CASES)).toEqual(['by_key|token_kinds']);
  });

  it('shows the costs of the worked-out bill', () => {
    const text = (split_by: string, chart_shows: string, row: string) =>
      run(BILL_LAB, { split_by, chart_shows }, 'none_shown').rows[row].text;
    const all: Part[] = ['website', 'mails', 'partner'];

    expect([rise('website'), rise('mails'), rise('partner')]).toEqual([100, 319, 9]);
    expect(text('no_split', 'cost_total', 'campaign')).toContain(
      `from ${month('last', ...all)} to ${month('now', ...all)}`
    );
    expect(text('by_feature', 'cost_total', 'campaign')).toContain(
      `${month('now', 'website', 'partner')} instead of ${month('last', 'website', 'partner')}`
    );
    expect(text('by_key', 'cost_total', 'campaign')).toContain(
      `${month('now', 'website')} instead of ${month('last', 'website')}`
    );
    expect(text('by_key', 'cost_total', 'stolen_key')).toContain(
      `${month('now', 'partner')} instead of ${month('last', 'partner')}. A rise of ${rise('partner')}%`
    );
    expect(text('by_feature', 'cost_total', 'stolen_key')).toContain(
      `$27. In the ${month('now', 'website', 'partner')}`
    );
    for (const split of ['by_feature', 'by_key']) {
      expect(text(split, 'cost_total', 'broken_cache')).toContain(
        `${month('now', 'mails')} instead of ${month('last', 'mails')}`
      );
      expect(text(split, 'per_request', 'broken_cache')).toContain(
        `$${mail('write').toFixed(3)} instead of $${mail('read').toFixed(3)}`
      );
    }

    const perDay = (when: keyof typeof MONTHS) =>
      all.reduce((a, part) => a + MONTHS[when][part], 0);
    const average = (when: keyof typeof MONTHS, requests: number) =>
      `$${(perDay(when) / requests).toFixed(3)}`;
    expect(text('no_split', 'per_request', 'campaign')).toContain('22,090 requests a day instead of 12,000');
    expect(text('no_split', 'per_request', 'broken_cache')).toContain(
      `${average('now', 20_000 + 1_000 + 1_090)} instead of ${average('last', 12_000)}`
    );
  });

  it('calls the smallest rise the most urgent one', () => {
    const win = run(BILL_LAB, { split_by: 'by_key', chart_shows: 'token_kinds' }, 'all_three');
    expect(win.note).toMatch(/smallest rise is the most urgent.*Disable or delete the partner's key first/);
  });
});
