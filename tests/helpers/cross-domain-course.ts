import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getExamContract } from '@/lib/content/exam-contracts';
import { SyllabusSchema, type SyllabusDocument } from '@/lib/content/schemas';

const SYLLABUS_PATH = path.resolve(
  __dirname,
  '../fixtures/demo-f-cross-domain/syllabus.yaml'
);

interface RawSyllabus {
  task_statements: Array<{ task_statement_id: string }>;
  [key: string]: unknown;
}

/** The made-up cross-domain Course (#232) as authored, with no `learner_label` in the file. */
export function readCrossDomainSyllabusYaml(): RawSyllabus {
  return parseYaml(fs.readFileSync(SYLLABUS_PATH, 'utf8')) as RawSyllabus;
}

/** The same Course, parsed, with each plain line filled in from the `demo-f` Exam contract. */
export function loadCrossDomainSyllabus(
  overrides: Record<string, unknown> = {}
): SyllabusDocument {
  const raw = readCrossDomainSyllabusYaml();
  const labels = new Map(
    getExamContract('demo-f', '1.0').taskStatements.map((ts) => [
      ts.taskStatementId,
      ts.learner_label,
    ])
  );
  return SyllabusSchema.parse({
    ...raw,
    task_statements: raw.task_statements.map((ts) => ({
      ...ts,
      learner_label: labels.get(ts.task_statement_id),
    })),
    ...overrides,
  });
}
