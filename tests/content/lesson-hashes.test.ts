import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { listAuthoredTutorRefs } from '@/lib/content/authored-tutor-refs';
import { computeCanonicalSha256 } from '@/lib/content/hash';
import { LessonSchema } from '@/lib/content/schemas';

const NEW_STEP_FIELDS = ['pinned_source_refs', 'excluded_source_refs', 'another_way_simulators'];

function readLessonFiles(): Array<{ file: string; raw: Record<string, unknown> }> {
  return fs
    .globSync('content/**/lessons/**/*.yaml')
    .sort()
    .map((file) => ({
      file: file.split(path.sep).join('/'),
      raw: parseYaml(fs.readFileSync(file, 'utf8')) as Record<string, unknown>,
    }));
}

describe('Lesson hashes and the optional Tutor fields', () => {
  /**
   * Recorded at c1730c7, before the fields existed. An approval names such a hash, so a field that
   * writes a default into the parsed Lesson would break the approval of every Lesson.
   * The four fields are taken out first: adding facts, pins or simulators leaves this list alone.
   * After any other edit to a Lesson, run this file with `-u`.
   */
  it('keeps the recorded hash of every Lesson and fixture', async () => {
    const lines = readLessonFiles().map(({ file, raw }) => {
      const { checked_facts: _facts, ...lesson } = raw;
      lesson.teaching_beats = (raw.teaching_beats as Array<Record<string, unknown>>).map((beat) =>
        Object.fromEntries(Object.entries(beat).filter(([key]) => !NEW_STEP_FIELDS.includes(key)))
      );
      return `${computeCanonicalSha256(LessonSchema.parse(lesson))}  ${file}`;
    });
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('lesson-hashes.txt');
  });
});

describe('the optional Tutor fields of a Lesson', () => {
  const lessonWith = (edit: (lesson: Record<string, unknown>, step: Record<string, unknown>) => void) => {
    const lesson = structuredClone(
      readLessonFiles().find(({ file }) => file.endsWith('look-lock/lessons/topic-3-1-lesson-1.yaml'))!.raw
    );
    edit(lesson, (lesson.teaching_beats as Array<Record<string, unknown>>)[0]);
    return LessonSchema.safeParse(lesson);
  };
  const fact = {
    id: 'denied_call_never_runs',
    wrong_belief: 'A denied call still runs once.',
    fact: 'A call that a PreToolUse hook denies never runs.',
    sources: ['claude-code/hooks#pretooluse-decision-control'],
    steps: ['beat_1_fix_hook_event'],
  };
  const messages = (result: ReturnType<typeof lessonWith>) =>
    result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);

  it('accepts pins, exclusions, simulators and facts, and lists the passages they name', () => {
    const result = lessonWith((lesson, step) => {
      step.pinned_source_refs = ['claude-code/hooks#pretooluse'];
      step.excluded_source_refs = ['claude-code/hooks#hook-lifecycle'];
      step.another_way_simulators = ['hook_lifecycle'];
      lesson.checked_facts = [
        fact,
        {
          ...fact,
          id: 'no_passage_states_it',
          sources: [],
          official_url: 'https://code.claude.com/docs/en/skills',
        },
      ];
    });

    expect(messages(result)).toEqual([]);
    expect(listAuthoredTutorRefs(result.data!)).toEqual([
      {
        field: 'pinned_source_refs',
        beatId: 'beat_1_fix_hook_event',
        factId: null,
        ref: { ref_type: 'section_key', ref_value: 'claude-code/hooks#pretooluse', scope_constraint: 'standard' },
      },
      {
        field: 'excluded_source_refs',
        beatId: 'beat_1_fix_hook_event',
        factId: null,
        ref: { ref_type: 'section_key', ref_value: 'claude-code/hooks#hook-lifecycle', scope_constraint: 'standard' },
      },
      {
        field: 'checked_facts',
        beatId: null,
        factId: 'denied_call_never_runs',
        ref: {
          ref_type: 'section_key',
          ref_value: 'claude-code/hooks#pretooluse-decision-control',
          scope_constraint: 'standard',
        },
      },
    ]);
  });

  it('lists nothing for a Lesson without them', () => {
    expect(listAuthoredTutorRefs(lessonWith(() => {}).data!)).toEqual([]);
  });

  it.each<[string, Parameters<typeof lessonWith>[0], RegExp]>([
    ['a page instead of a section', (_, s) => (s.pinned_source_refs = ['claude-code/hooks']), /slug#section/],
    ['a link instead of a section', (_, s) => (s.pinned_source_refs = ['https://code.claude.com/docs/en/hooks#a']), /slug#section/],
    ['a chunk instead of a section', (_, s) => (s.pinned_source_refs = ['claude-code/hooks#a#000']), /slug#section/],
    ['the same pin twice', (_, s) => (s.pinned_source_refs = ['a/b#c', 'a/b#c']), /twice/],
    [
      'an empty pinned_source_refs list',
      (_, s) => (s.pinned_source_refs = []),
      /pinned_source_refs: Leave the field out/,
    ],
    [
      'more than 14 pins',
      (_, s) => (s.pinned_source_refs = Array.from({ length: 15 }, (_, i) => `a/b#s${i}`)),
      /pinned_source_refs:.*<=14/,
    ],
    [
      'an empty excluded_source_refs list',
      (_, s) => (s.excluded_source_refs = []),
      /excluded_source_refs: Leave the field out/,
    ],
    [
      'a passage both pinned and excluded',
      (_, s) => Object.assign(s, { pinned_source_refs: ['a/b#c'], excluded_source_refs: ['a/b#c'] }),
      /both pinned and excluded/,
    ],
    [
      'an empty another_way_simulators list',
      (_, s) => (s.another_way_simulators = []),
      /another_way_simulators: Leave the field out/,
    ],
    ['an unknown simulator', (_, s) => (s.another_way_simulators = ['invoice']), /another_way_simulators/],
    ['an empty checked_facts list', (l) => (l.checked_facts = []), /checked_facts:.*>=1/],
    ['a fourth fact', (l) => (l.checked_facts = [1, 2, 3, 4].map((n) => ({ ...fact, id: `fact_${n}` }))), /checked_facts:.*<=3/],
    ['two facts with one id', (l) => (l.checked_facts = [fact, fact]), /Duplicate checked_facts id/],
    ['a fact for a Step that does not exist', (l) => (l.checked_facts = [{ ...fact, steps: ['beat_9'] }]), /beat_9/],
    ['a fact without any source', (l) => (l.checked_facts = [{ ...fact, sources: [] }]), /official_url/],
    [
      'a source that is not official',
      (l) => (l.checked_facts = [{ ...fact, sources: [], official_url: 'https://example.com/hooks' }]),
      /official/,
    ],
  ])('refuses %s', (_name, edit, message) => {
    expect(messages(lessonWith(edit)).join('\n')).toMatch(message);
  });
});
