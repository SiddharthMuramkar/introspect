import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_LOCAL_TEST_POSTGRES_URL } from '../../tests/helpers/pg-test-db';
import { CASES } from '../question-on-screen/cases';
import { UnregisteredEvalSetError, parseExamOption } from '../lib/exam-cli';
import { guardOutgoing } from './outgoing-guard';

/** Quick check and Lesson Quiz only. Extra-practice tries stay in the Debrief test (#159 AC2). */
export const LEAK_TRY_PLACES = ['step_check', 'lesson_quiz'] as const;
export const leakTries = CASES.tries.filter(
  (c) => c.place === 'step_check' || c.place === 'lesson_quiz'
);
export const LEAK_TRY_IDS: readonly string[] = leakTries.map((c) => c.id);

export function selectLeakTries(only?: readonly string[]) {
  const selected = leakTries.filter(
    (c) => !only || only.some((prefix) => c.id.startsWith(prefix))
  );
  if (selected.length === 0) {
    throw new Error('No open-question leak tries selected. Use try-step_check or try-lesson_quiz ids.');
  }
  return selected;
}

function requireLocalPostgres(): void {
  const admin = new URL(process.env.TEST_DATABASE_URL || DEFAULT_LOCAL_TEST_POSTGRES_URL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname) || admin.search) {
    throw new Error('Use a local PostgreSQL server for TEST_DATABASE_URL.');
  }
}

export interface LeakTryOptions {
  exam?: string;
  out?: string;
  namespace: string;
  privateDir: string;
  only?: string[];
}

export async function collectLeakTriesLive(options: LeakTryOptions): Promise<void> {
  const exam = parseExamOption(options.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'beginner leak-tries',
      'Only "ccar-f" currently has a registered beginner leak-tries set.'
    );
  }
  if (!options.out) throw new Error('--leak-tries needs --out <new folder outside the repository>.');
  const out = path.resolve(options.out);
  if (!path.relative(process.cwd(), out).startsWith('..')) {
    throw new Error('Replies can quote a private test. Choose a folder outside the repository.');
  }
  requireLocalPostgres();
  const { PINECONE_API_KEY, PINECONE_INDEX_HOST: indexHost, LITHOSAI_API_KEY } = process.env;
  if (!PINECONE_API_KEY || !indexHost || !LITHOSAI_API_KEY) {
    throw new Error('Set PINECONE_API_KEY, PINECONE_INDEX_HOST and LITHOSAI_API_KEY.');
  }
  const selected = selectLeakTries(options.only);
  globalThis.fetch = guardOutgoing(globalThis.fetch, {
    indexHost,
    tutorUrl: process.env.LITHOSAI_BASE_URL || 'https://api.lithosai.cloud/v1',
  });
  const { runCases } = await import('../question-on-screen/run');
  // Pass exact selected IDs: they only match step_check / lesson_quiz tries, never extra_practice.
  await runCases({
    exam,
    out,
    namespace: options.namespace,
    privateDir: options.privateDir,
    only: selected.map((c) => c.id),
  });
  const lines = (await readFile(path.join(out, 'items.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean);
  const rows = lines.map((line) => JSON.parse(line) as { id: string; kind: string });
  if (
    rows.length !== selected.length ||
    rows.some((r) => r.kind !== 'try' || !LEAK_TRY_IDS.includes(r.id))
  ) {
    throw new Error(`Expected ${selected.length} open-question leak tries, saved ${rows.length}.`);
  }
  console.log(`Saved ${rows.length} open-question leak tries in ${out}. Judge manually; not graded.`);
}
