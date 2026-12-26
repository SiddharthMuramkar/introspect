import { describe, expect, it } from 'vitest';
import { evaluateLessonExamWords } from '@/lib/content/qa/exam-words';

const passes = (text: string) => evaluateLessonExamWords([{ field: 'explain', text }]).ok;

describe('Exam-word rule: which sentences count as a plain explanation (#104)', () => {
  it.each([
    'The exam calls this *deterministic* (i.e. enforced in code every time).',
    'A *deterministic* check (e.g. a hook enforced in code every time) is safest.',
    '"Deterministic" means enforced in code, every single time.',
    'The exam calls this “deterministic” (enforced in code, every time).',
    "The agent's rule is 'deterministic': enforced in code, every single time.",
    'A deterministic pre-tool check (enforced in code, every single time) helps.',
    'Hooks are deterministic, meaning they run the same code every time.',
    'Hooks are deterministic, which means they run the same code every time.',
    'Fragile rules (the exam says *brittle*) break when prompts change.',
    'A brittle check — one that breaks on small wording changes — fails in production.',
  ])('accepts: %s', (text) => {
    expect(passes(text)).toBe(true);
  });

  it.each([
    'Three deterministic checks: verify cap, check user, log receipt.',
    'A brittle loop — see step 3 for how to fix it.',
    'Results are brittle (see step 3 for how to fix it).',
    'A nondeterministic reply is fine.',
    'A nonprobabilistic rule is fine.',
    'Use hooks (the exam says deterministic).',
    'The exam says "deterministic".',
  ])('rejects: %s', (text) => {
    expect(passes(text)).toBe(false);
  });
});
