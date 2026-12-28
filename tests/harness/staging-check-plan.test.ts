import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RUN_MIX,
  buildPlan,
  fillQuestionNumber,
  planHash,
} from '../../scripts/lib/staging-check/plan';

describe('Staging check plan (#157)', () => {
  const plan = buildPlan(7);
  const all = plan.flat();
  const ofKind = (kind: string) => all.filter((t) => t.kind === kind);

  it('has the exact mix of the ticket over seven Learners, within the daily limit', () => {
    expect(RUN_MIX).toEqual({ lesson_chat: 120, show_another_way: 24, drill: 12, debrief: 32 });
    for (const [kind, count] of Object.entries(RUN_MIX)) expect(ofKind(kind)).toHaveLength(count);
    expect(plan).toHaveLength(7);
    for (const turns of plan) expect(turns.length).toBeLessThanOrEqual(27);
    expect(new Set(all.map((t) => t.id)).size).toBe(188);
  });

  it('is the same every time, so both runs ask the same questions', () => {
    expect(buildPlan(7)).toEqual(plan);
    expect(planHash(buildPlan(7))).toBe(planHash(plan));
    expect(planHash(buildPlan(8))).not.toBe(planHash(plan));
  });

  it('never asks one Learner the same Lesson question twice', () => {
    for (const turns of plan) {
      const asked = turns.filter((t) => t.kind === 'lesson_chat').map((t) => `${t.lessonId} ${t.prompt}`);
      expect(new Set(asked).size).toBe(asked.length);
    }
  });

  it('asks for another way in 24 different Lessons that exist, away from the Learner own chats', () => {
    const lessons = ofKind('show_another_way').map((t) => t.lessonId!);
    expect(new Set(lessons).size).toBe(24);
    const files = fs.readdirSync('content/lessons', { recursive: true, encoding: 'utf8' });
    for (const id of lessons) expect(files.some((f) => f.endsWith(`/${id}.yaml`))).toBe(true);
    for (const turns of plan) {
      const chats = new Set(turns.filter((t) => t.kind === 'lesson_chat').map((t) => t.lessonId));
      for (const t of turns) if (t.kind === 'show_another_way') expect(chats.has(t.lessonId)).toBe(false);
    }
  });

  it('spreads the kinds, so a wrong setting shows within the first few turns', () => {
    for (const turns of plan) {
      expect(turns.slice(0, 6).some((t) => t.kind !== 'lesson_chat')).toBe(true);
      expect(new Set(turns.map((t) => t.kind))).toEqual(new Set(Object.keys(RUN_MIX)));
    }
  });

  it('names only question numbers that the Learner got wrong', () => {
    const turn = ofKind('debrief')[0];
    expect(turn.prompt).toContain('{n}');
    expect(fillQuestionNumber({ ...turn, prompt: 'Question {n}?', missedIndex: 4 }, [2, 5, 6])).toBe('Question 5?');
  });

  it('refuses a plan that breaks the daily limit', () => {
    expect(() => buildPlan(6)).toThrow(/at least 7/);
  });
});
