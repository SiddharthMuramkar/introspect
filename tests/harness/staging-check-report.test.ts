import { describe, expect, it } from 'vitest';
import { RUN_MIX, TURN_KINDS } from '../../scripts/lib/staging-check/plan';
import {
  buildReport,
  compareReports,
  formatComparison,
  formatReport,
  type RunHeader,
  type TurnRow,
} from '../../scripts/lib/staging-check/report';

const BASE = 'deepseek-ai/DeepSeek-V4.1-Flash';

function header(setting: 'off' | 'on'): RunHeader {
  return {
    type: 'run',
    setting,
    baseUrl: 'https://introspect-staging.vercel.app',
    planHash: 'abc',
    learners: setting === 'off' ? [1, 2, 3, 4, 5, 6, 7] : [8, 9, 10, 11, 12, 13, 14],
    startedAt: '2026-12-28T10:00:00.000Z',
  };
}

function rows(setting: 'off' | 'on', patch: (row: TurnRow, i: number) => Partial<TurnRow> = () => ({})): TurnRow[] {
  return TURN_KINDS.flatMap((kind) =>
    Array.from({ length: RUN_MIX[kind] }, (_, i): TurnRow => {
      const isView = kind === 'show_another_way' || kind === 'drill';
      const ultra = setting === 'on' && kind !== 'lesson_chat';
      const row: TurnRow = {
        type: 'turn',
        id: `${kind}-${i}`,
        learner: 1,
        kind,
        turnId: `turn_${kind}_${i}`,
        answered: true,
        failure: null,
        firstWordMs: 1_000,
        wholeTurnMs: 5_000,
        viewOnScreenMs: isView ? (setting === 'on' ? 3_000 : 5_000) : null,
        modelId: ultra ? `${BASE}-ultra` : BASE,
        effort: kind === 'lesson_chat' ? 'none' : 'low',
        fitsSetting: true,
        inputTokens: 1_000,
        completionTokens: 100,
        cachedTokens: 500,
      };
      return { ...row, ...patch(row, i) };
    })
  );
}
const report = (setting: 'off' | 'on', patch?: Parameters<typeof rows>[1]) =>
  buildReport(header(setting), [], rows(setting, patch));

describe('Staging check report (#157)', () => {
  it('gives median and p95 per kind, and the tier and effort the server reported', () => {
    const r = report('on', (row, i) => (row.kind === 'lesson_chat' ? { firstWordMs: (i + 1) * 10 } : {}));
    expect(r.kinds.lesson_chat).toMatchObject({
      planned: 120,
      done: 120,
      unanswered: 0,
      firstWordMs: { median: 600, p95: 1_140, count: 120 },
      policies: { 'base/none': 120 },
    });
    expect(r.kinds.show_another_way).toMatchObject({
      viewOnScreenMs: { median: 3_000, count: 24 },
      policies: { 'ultra/low': 24 },
    });
    expect(r.complete).toBe(true);
    const text = formatReport(r);
    expect(text).toContain('| Lesson chat | 120 | 0 | 0.60 s | 1.14 s |');
    expect(text).toContain('ultra/low');
  });

  it('keeps an unanswered turn out of the times and lists it with its reason', () => {
    const r = report('on', (row, i) =>
      row.kind === 'debrief' && i === 3
        ? { answered: false, failure: 'http_503', firstWordMs: null, wholeTurnMs: null }
        : {}
    );
    expect(r.kinds.debrief).toMatchObject({ unanswered: 1, firstWordMs: { count: 31 } });
    expect(r.unanswered).toEqual([{ id: 'debrief-3', kind: 'debrief', turnId: 'turn_debrief_3', failure: 'http_503' }]);
  });

  it('counts an answer without a view separately from an unanswered turn', () => {
    const r = report('on', (row, i) => (row.kind === 'drill' && i < 2 ? { viewOnScreenMs: null } : {}));
    expect(r.kinds.drill).toMatchObject({ unanswered: 0, viewOnScreenMs: { count: 10 } });
    expect(formatReport(r)).toContain('10 of 12');
  });

  it('passes every criterion for a good pair', () => {
    const c = compareReports(report('off'), report('on'));
    expect(c.criteria.every((x) => x.passed)).toBe(true);
    expect(c.passed).toBe(true);
    const text = formatComparison(c);
    expect(text).toContain('40% shorter');
    expect(text).toContain('PASS');
  });

  it.each([
    ['an unanswered turn with the setting on', undefined, (row: TurnRow, i: number) => (row.kind === 'drill' && i === 0 ? { answered: false } : {})],
    ['a view that is only 20% faster', undefined, (row: TurnRow) => (row.kind === 'show_another_way' ? { viewOnScreenMs: 4_000 } : {})],
    ['a first word over 1.5 s while off was fast', undefined, (row: TurnRow) => (row.kind === 'lesson_chat' ? { firstWordMs: 1_501 } : {})],
    ['a first word more than 0.2 s slower than a slow off run', (row: TurnRow) => (row.kind === 'lesson_chat' ? { firstWordMs: 1_600 } : {}), (row: TurnRow) => (row.kind === 'lesson_chat' ? { firstWordMs: 1_801 } : {})],
    ['no view at all', undefined, (row: TurnRow) => (row.kind === 'show_another_way' ? { viewOnScreenMs: null } : {})],
    ['a turn on the wrong tier', undefined, (row: TurnRow, i: number) => (row.kind === 'debrief' && i === 0 ? { fitsSetting: false } : {})],
  ])('fails for %s', (_name, off, on) => {
    expect(compareReports(report('off', off), report('on', on)).passed).toBe(false);
  });

  it('allows 0.2 s more when the off run was already over 1.5 s', () => {
    const slow = (ms: number) => (row: TurnRow) => (row.kind === 'lesson_chat' ? { firstWordMs: ms } : {});
    expect(compareReports(report('off', slow(1_600)), report('on', slow(1_800))).passed).toBe(true);
  });

  it('refuses pairs that can not be compared', () => {
    const off = report('off');
    expect(() => compareReports(off, report('off'))).toThrow(/off and one on/);
    expect(() => compareReports(off, { ...report('on'), planHash: 'other' })).toThrow(/same questions/);
    const partial = buildReport(header('on'), [], rows('on').slice(1));
    expect(partial.complete).toBe(false);
    expect(() => compareReports(off, partial)).toThrow(/not complete/);
  });
});
