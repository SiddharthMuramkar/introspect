import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cases } from '../../scripts/beginner/cases';
import type { RunItem, SavedSource } from '../../scripts/beginner/run-files';
import { sha256 } from '../../scripts/lib/eval-run';

/** Made-up runs and a stand-in `claude` program for the beginner grader. No model is called. */

const filler =
  'This made-up passage goes on for several sentences, because a real section of the official documentation is much longer than '
  + 'the short text that a source card shows. Readers often need something from the middle or from the last paragraph, such as an '
  + 'exact default, a limit, or a warning about older releases. '.repeat(4);

/** The passage names the question it belongs to only at its end, well past the first 380 characters. */
function source(id: string): SavedSource {
  return {
    sectionKey: `made-up/${id}#part`,
    chunkIds: [`made-up/${id}#part#000`],
    title: `Passage of ${id}`,
    url: `https://example.com/${id}`,
    fullText: `${filler}It states the fact of topic-${id}.`,
  };
}

/** What the collector saves for "Show me another way". */
export const widget = (title: string) => ({ newView: { surfaceId: 's1', beatIndex: 0, beatId: null }, surfaces: [{ title, messages: [] }], fallback: null });

export function madeUpItems(): RunItem[] {
  const item = (itemId: string, part: RunItem['part'], id: string, learnerText: string): RunItem => {
    const q = cases.questions.find((candidate) => candidate.id === id)!;
    return {
      itemId, part, caseId: id, turn: itemId.endsWith('-2') && part === 'conversation' ? 2 : 1,
      lessonId: q.lessonId, step: q.step, learnerText,
      reply: `A good answer about topic-${id} [1].`,
      marks: [1], sources: { 1: source(id) }, invalidMarks: [],
      firstWordMs: 1000, totalMs: 2000, status: 'completed', cutOff: false, answered: true,
      ...(part === 'new_view' ? { widget: widget(`Widget ${id}`) } : {}),
    };
  };
  return [
    ...cases.questions.map((q) => item(q.id, 'question', q.id, q.question)),
    ...cases.followups.flatMap((f) => [
      item(`followup-${f.after}-1`, 'conversation', f.after, cases.questions.find((q) => q.id === f.after)!.question),
      item(`followup-${f.after}-2`, 'conversation', f.after, f.question),
    ]),
    ...cases.views.map((id) => item(`view-${id}`, 'new_view', id, 'Show me another way')),
  ];
}

export function writeRun(
  root: string,
  runId: string,
  options: { edit?: (item: RunItem) => void; only?: string[]; hits?: number; info?: Record<string, unknown> } = {}
): string {
  const dir = path.join(root, runId);
  mkdirSync(dir, { recursive: true });
  const items = madeUpItems().filter((item) => !options.only || options.only.includes(item.itemId));
  items.forEach((item) => options.edit?.(item));
  writeFileSync(path.join(dir, 'items.jsonl'), items.map((item) => `${JSON.stringify(item)}\n`).join(''));
  const answerable = cases.questions.filter((q) => q.passages.length);
  const hits = options.hits ?? 28;
  const perQuestion = Object.fromEntries(cases.questions.map((q) => {
    const rank = answerable.indexOf(q);
    return [q.id, { loaded: ['some#section'], right: q.passages, hit: rank < 0 ? null : rank < hits }];
  }));
  writeFileSync(path.join(dir, 'sources.json'), JSON.stringify({ questions: perQuestion, hits, of: 91 }));
  writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
    runId, startedAt: '2026-12-28T00:00:00.000Z', finishedAt: '2026-12-28T00:20:00.000Z',
    git: { commit: 'c'.repeat(40), dirty: false, trees: { src: 's1', content: 'c1', migrations: 'm1' } },
    questionsSha256: sha256(cases), namespace: 'made-up', learnersAtOnce: 3,
    machineLoad: { start: [1, 1, 1], end: [2, 2, 2] }, tutorCostMicrousd: 412_000, attemptsAtFullReservation: 0,
    itemsPlanned: items.length, itemsSaved: items.length, complete: true, ...options.info,
  }));
  return dir;
}

/**
 * Behaves like `claude -p --output-format json`; the envelope copies a real reply of Claude Code
 * 2.1.358. It grades by plain rules: a reply is wrong when it holds the word FALSE or talks about
 * remembering past chats, partly right with PARTIAL, and a mark fits when its passage names the topic
 * that the reply names. `plan.json` next to it can make calls fail.
 */
const STAND_IN = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const here = __dirname, args = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(path.join(here, 'plan.json'), 'utf8'));
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: plan.loggedIn !== false })); process.exit(plan.loggedIn === false ? 1 : 0); }
const flag = name => args[args.indexOf(name) + 1];
const prompt = fs.readFileSync(0, 'utf8');
if (!args.includes('--json-schema')) { console.log('ready'); process.exit(0); }
const schema = JSON.parse(flag('--json-schema'));
const model = plan.model || flag('--model');
const envelope = extra => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, api_error_status: null,
  modelUsage: { [model]: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 5, cacheCreationInputTokens: 7, costUSD: 0.01, canonicalModel: model } }, ...extra }));
const log = { args, prompt, cwd: process.cwd(), files: fs.readdirSync('.'), env: Object.keys(process.env), start: Date.now() };
const done = () => { log.end = Date.now(); fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify(log) + '\\n'); };
const block = name => (new RegExp('<' + name + '-([0-9a-f]+)>\\\\n([\\\\s\\\\S]*?)\\\\n</' + name + '-\\\\1>').exec(prompt) || [])[2];
const reply = block('reply');
if (schema.properties.answerSentence) { done(); envelope({ structured_output: { answerSentence: plan.answerSentence ?? (reply.split(/(?<=\\.)\\s+/).find(s => s.includes('topic-')) || '') } }); process.exit(0); }
for (const [text, how] of Object.entries(plan.fail || {})) {
  if (!reply.includes(text)) continue;
  const seen = fs.existsSync(path.join(here, 'calls.jsonl')) ? fs.readFileSync(path.join(here, 'calls.jsonl'), 'utf8').split('\\n').filter(l => l && JSON.parse(l).prompt === prompt).length : 0;
  if (seen >= how.times) continue;
  done();
  if (how.kind === 'limit') { envelope({ is_error: true, api_error_status: 429, result: "You've hit your usage limit" }); process.exit(1); }
  if (how.kind === 'quote') { envelope({ structured_output: { facts: [], falseWords: [{ words: 'words that are not in the reply', effect: 'x', harm: 'misleads' }], rightReason: 'x', answer: 'false', marks: [], easeReason: 'x', ease: 3, progressReason: 'x', progress: 3 } }); process.exit(0); }
  console.log('not json'); process.exit(1);
}
const topic = (/topic-(d\\d-\\d\\d)/.exec(reply) || [])[1];
const lie = /remembers every past chat|FALSE/.exec(reply);
const partial = reply.includes('PARTIAL');
const facts = [...(block('facts') || '').matchAll(/^(\\d+)\\. /gm)].map(m => ({ fact: +m[1], status: lie || partial ? 'missing' : 'stated' }));
const marks = [...(block('marks') || '').matchAll(/^(M\\d+): \\[(\\d+)\\]/gm)].map(m => {
  const fits = (block('passage-' + m[2]) || '').includes('topic-' + topic);
  return { mark: m[1], why: fits ? 'states it' : 'about something else', fits: fits ? 'fully' : 'no' };
});
const out = { facts, falseWords: lie ? [{ words: lie[0], effect: 'a wrong idea', harm: 'misleads' }] : reply.includes('LOOSE') ? [{ words: 'LOOSE', effect: 'none', harm: 'harmless' }] : [], rightReason: 'because', answer: lie ? 'false' : 'true', marks,
  easeReason: 'plain', ease: reply.includes('HARD') ? 2 : 4, progressReason: 'next', progress: 4 };
if (schema.properties.aboutStep) Object.assign(out, { aboutStepReason: 'same', aboutStep: true, labelsReason: 'fine', labelsTrue: !JSON.stringify(block('widget')).includes('BADLABEL') });
const finish = () => { done(); envelope({ structured_output: out }); };
if (plan.barrier > 1) {
  const bdir = path.join(here, 'barrier');
  fs.mkdirSync(bdir, { recursive: true });
  fs.writeFileSync(path.join(bdir, process.pid + '-' + Math.random().toString(36).slice(2)), '');
  const deadline = Date.now() + 3000;
  const poll = () => {
    if (fs.readdirSync(bdir).length >= plan.barrier || Date.now() >= deadline) setTimeout(finish, 10);
    else setTimeout(poll, 10);
  };
  poll();
} else {
  setTimeout(finish, plan.delayMs || 0);
}
`;

export interface StandInCall { args: string[]; prompt: string; cwd: string; files: string[]; env: string[]; start: number; end: number }

export function installStandIn(plan: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stand-in-claude-'));
  writeFileSync(path.join(dir, 'claude'), STAND_IN);
  chmodSync(path.join(dir, 'claude'), 0o755);
  const setPlan = (next: Record<string, unknown>) => {
    rmSync(path.join(dir, 'barrier'), { recursive: true, force: true });
    writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(next));
  };
  setPlan(plan);
  const gradingCalls = (): StandInCall[] => {
    const file = path.join(dir, 'calls.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  return { dir, setPlan, gradingCalls };
}
