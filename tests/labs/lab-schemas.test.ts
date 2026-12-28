import { describe, expect, it } from 'vitest';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { LAB_SAMPLES, readLabSample, readRawLabSample, type LabSampleForm } from './lab-samples';

const FORMS = Object.keys(LAB_SAMPLES) as LabSampleForm[];

/** Issues after one change to a good sample. */
function issuesAfter(form: LabSampleForm, change: (lab: any) => void): string {
  const raw = readRawLabSample(form);
  change(raw.lab);
  const result = WidgetAssetSchema.safeParse(raw);
  return result.success ? '' : result.error.issues.map((i) => i.message).join('\n');
}

describe('Lab content schemas (#138)', () => {
  it.each(FORMS)('accepts the complete sample of the form "%s"', (form) => {
    expect(issuesAfter(form, () => {})).toBe('');
    expect(readLabSample(form).lab.form).toBe(form);
  });

  it('refuses a form of the other kind', () => {
    const raw = readRawLabSample('turns');
    expect(WidgetAssetSchema.safeParse({ ...raw, widget_kind: 'what_if_lab' }).success).toBe(false);
  });

  it('refuses a table with a missing, a doubled or an unreachable row', () => {
    expect(issuesAfter('guess_and_run', (lab) => lab.rows[0].outcomes.pop())).toMatch(/No row for/);
    expect(
      issuesAfter('guess_and_run', (lab) => lab.rows[1].outcomes.push(lab.rows[1].outcomes[0]))
    ).toMatch(/2 rows for/);
    expect(issuesAfter('size', (lab) => lab.results.pop())).toMatch(/No row for/);
    expect(issuesAfter('change_a_fact', (lab) => lab.results.pop())).toMatch(/No row for/);
    expect(issuesAfter('build', (lab) => lab.rounds[0].results[0].pieces.pop())).toMatch(
      /No row for "new_text\+result_300\+result_301"/
    );
    expect(issuesAfter('order', (lab) => lab.results[0].orders.pop())).toMatch(/No row for/);
  });

  it('refuses more than 4 controls, 5 facts or 64 combinations', () => {
    const options = [1, 2, 3, 4].map((n) => ({ id: `o${n}`, label: `Option ${n}` }));
    const control = (n: number) => ({
      type: 'options',
      id: `extra_${n}`,
      label: 'Extra',
      start: 'o1',
      options,
    });
    expect(
      issuesAfter('guess_and_run', (lab) => lab.controls.push(...[1, 2, 3].map(control)))
    ).toMatch(/At most 4 controls/);
    expect(issuesAfter('guess_and_run', (lab) => lab.controls.push(control(1), control(2)))).toMatch(
      /96 combinations, at most 64/
    );
    expect(issuesAfter('change_a_fact', (lab) => (lab.sentences = lab.sentences.slice(0, 1)))).not.toBe(
      ''
    );
  });

  it('refuses number ranges with a gap or an overlap', () => {
    const setFrom = (from: number) => (lab: any) => (lab.controls[0].ranges[1].from = from);
    expect(issuesAfter('guess_and_run', setFrom(8))).toMatch(/no gap, no overlap/);
    expect(issuesAfter('guess_and_run', setFrom(6))).toMatch(/no gap, no overlap/);
  });

  it('refuses a goal that no setting reaches', () => {
    expect(
      issuesAfter('guess_and_run', (lab) => (lab.rows[0].outcomes[2].right = false))
    ).toMatch(/No setting reaches the goal/);
  });

  it('refuses a cache row that does not follow from the order', () => {
    expect(issuesAfter('order', (lab) => (lab.results[0].from_cache = ['tools', 'rules']))).toMatch(
      /reuses \[tools\]/
    );
  });

  it('refuses a round that one switch cannot solve, and a trick that moves the best answer', () => {
    expect(issuesAfter('change_a_fact', (lab) => (lab.rounds[0].target = 'full'))).toMatch(
      /0 switches solve this round/
    );
    expect(issuesAfter('change_a_fact', (lab) => (lab.rounds[1].switches = 'found'))).toMatch(
      /must stay the same/
    );
  });

  it('refuses a request with more than 14 lines at once or more tokens than the limit', () => {
    expect(issuesAfter('size', (lab) => (lab.limit_tokens = 50_000))).toMatch(/tokens do not fit/);
    expect(
      issuesAfter('size', (lab) => {
        for (let n = 1; n <= 4; n += 1) {
          lab.parts.push({ id: `more_${n}`, name: 'More', pieces: [{ text: '{}', tokens: 1 }] });
        }
      })
    ).toMatch(/More than 7 parts/);
  });

  it('refuses a message that is not one JSON message, and an unknown number in a text', () => {
    expect(issuesAfter('turns', (lab) => (lab.messages[0].code = 'hello'))).toMatch(/valid JSON/);
    expect(
      issuesAfter('guess_and_run', (lab) => (lab.results[0].why = 'After {rounds} rounds.'))
    ).toMatch(/"\{rounds\}" is not a number field/);
  });

  it('finds every text of a lab for the Section 17 scan, and no ids', () => {
    const texts = collectLabTexts(readLabSample('build').lab);
    const all = texts.map((t) => t.text);
    expect(all).toContain('Change the delivery to clay pots.');
    expect(all).toContain('Result for `call_301`, flagged `is_error`');
    expect(all).toContain('Claude never asked for `call_300` in its last reply.');
    expect(all).not.toContain('result_301');
    const sizeTexts = collectLabTexts(readLabSample('size').lab).map((t) => t.text);
    expect(sizeTexts).toContain(', light');
    expect(sizeTexts).not.toContain('middle');
  });
});
