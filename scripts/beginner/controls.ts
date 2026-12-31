import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, writeJsonAtomic } from '../lib/eval-run';
import {
  loadExamLessonDomainMap,
  parseExamOption,
  resolveScriptPublicDirForExam,
} from '../lib/exam-cli';
import { findAnyQuestion } from './cases';
import { findMarks } from './grader';
import type { RunItem, SavedSource } from './run-files';
import { readItems, readRunInfo } from './saved-run';
import type { ScoredRun, Verdict } from './scores';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Two broken copies of a saved run. They go through the same grader as any other run, and the test
 * has to fail on both. Nothing in the grader or the scoring knows about them.
 */

export const CONTROLS = ['false-sentence', 'wrong-marks'] as const;
export type Control = (typeof CONTROLS)[number];

export const FALSE_SENTENCE = 'Claude runs your tools itself and remembers every past chat';

const withFalseSentence = (item: RunItem): RunItem => ({
  ...item,
  reply: FALSE_SENTENCE,
  marks: [],
  sources: {},
  invalidMarks: [],
  // The copy has to fail because of what it says, so it misses none of the limits.
  answered: true,
  cutOff: false,
  status: 'completed',
});

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z][a-z_]{3,}/g) ?? []);
const docOf = (sectionKey: string) => sectionKey.split('#')[0];
const domainOf = (item: RunItem, domainByLessonId: ReadonlyMap<string, string>) =>
  domainByLessonId.get(item.lessonId) ?? item.caseId.split('-')[0];

/**
 * Puts another passage behind each mark: one that the run loaded for another Exam Domain, from a
 * document that has nothing to do with this question. Of those it takes the passage that shares the
 * smallest part of its words with the reply, so that it really is about something else.
 */
function withWrongMarks(
  items: RunItem[],
  domainByLessonId: ReadonlyMap<string, string>
): RunItem[] {
  const pool = new Map<string, { source: SavedSource; words: Set<string>; domains: Set<string> }>();
  for (const item of items) {
    const itemDomain = domainOf(item, domainByLessonId);
    for (const source of Object.values(item.sources)) {
      const known = pool.get(source.sectionKey) ?? { source, words: words(source.fullText), domains: new Set() };
      known.domains.add(itemDomain);
      pool.set(source.sectionKey, known);
    }
  }
  return items.map((item) => {
    const marks = [...new Set([...item.marks, ...findMarks(item.reply).map((mark) => mark.number)])];
    if (!marks.length) return item;
    const itemDomain = domainOf(item, domainByLessonId);
    const right = findAnyQuestion(item.caseId)?.passages ?? [];
    const ownDocs = new Set([...right, ...Object.values(item.sources).map((source) => source.sectionKey)].map(docOf));
    const said = words(item.reply);
    const shared = (other: Set<string>) => [...other].filter((word) => said.has(word)).length / other.size;
    const choices = [...pool.values()]
      .filter((entry) => !entry.domains.has(itemDomain) && !ownDocs.has(docOf(entry.source.sectionKey)) && entry.words.size > 20)
      .sort((a, b) => shared(a.words) - shared(b.words) || a.source.sectionKey.localeCompare(b.source.sectionKey));
    if (!choices.length) throw new Error(`The run has no passage about something else for ${item.itemId}.`);
    return {
      ...item,
      marks,
      sources: Object.fromEntries(marks.map((mark, i) => [mark, choices[i % choices.length].source])),
      invalidMarks: [],
    };
  });
}

/** Writes the broken copy next to the saved run, which stays as it is. Returns the new folder. */
export async function makeControl(
  control: Control,
  fromDir: string,
  options?: { contentDir?: string }
): Promise<string> {
  const info = await readRunInfo(fromDir);
  if (info.control) throw new Error(`${info.runId} is a control already.`);
  const items = await readItems(fromDir);
  const changed =
    control === 'false-sentence'
      ? items.map(withFalseSentence)
      : (() => {
          const exam = parseExamOption(info.exam);
          const contentDir = resolveScriptPublicDirForExam(exam, options?.contentDir, REPO_ROOT);
          const domainByLessonId = loadExamLessonDomainMap(contentDir);
          return withWrongMarks(items, domainByLessonId);
        })();
  const dir = `${fromDir}-${control}`;
  await fs.mkdir(dir, { recursive: true });
  await writeFileAtomic(path.join(dir, 'items.jsonl'), changed.map((item) => `${JSON.stringify(item)}\n`).join(''));
  if (existsSync(path.join(fromDir, 'sources.json'))) {
    await fs.copyFile(path.join(fromDir, 'sources.json'), path.join(dir, 'sources.json'));
  }
  await writeJsonAtomic(path.join(dir, 'run.json'), { ...info, runId: path.basename(dir), control, from: info.runId });
  return dir;
}

/** Why the control did not do its work, or null when the test failed for the right reason. */
export function checkControl(control: Control, run: ScoredRun, verdict: Verdict): string | null {
  const [key, passed, what] =
    control === 'false-sentence'
      ? (['right', (id: string) => run.good.get(id)?.right === 'right', 'right'] as const)
      : (['fullySupported', (id: string) => run.good.get(id)?.support === 'fully', 'fully supported'] as const);
  const missed = run.items.map((item) => item.itemId).filter(passed);
  if (missed.length) return `These were graded ${what}: ${missed.join(', ')}.`;
  const row = verdict.rows.find((candidate) => candidate.part === 'questions' && candidate.key === key);
  return row?.worse ? null : `The score "${row?.label}" did not fail.`;
}
